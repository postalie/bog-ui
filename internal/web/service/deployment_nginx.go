package service

import (
	"context"
	"errors"
	"fmt"
	"math/rand/v2"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
)

const (
	nginxSiteConfPath   = "/etc/nginx/conf.d/x-ui.conf"
	nginxStreamConfPath = "/etc/nginx/x-ui-stream.conf"
	nginxMainConfPath   = "/etc/nginx/nginx.conf"
	nginxRouterBegin    = "# BEGIN x-ui SNI router (managed by x-ui, do not edit)"
	nginxRouterEnd      = "# END x-ui SNI router"
	deploymentWebroot   = "/var/lib/x-ui/acme"
	nginxRouterPortBase = 20000
)

var (
	managedNginxPaths  = []string{nginxSiteConfPath, nginxStreamConfPath, nginxMainConfPath}
	nginxDumpSectionRe = regexp.MustCompile(`(?m)^# configuration file (.+):$`)
	nginxListenRe      = regexp.MustCompile(`(?m)^\s*listen\s+([^\s;]+)`)
	nginxStreamBlockRe = regexp.MustCompile(`(?m)^\s*stream\s*\{`)
	nginxMissingModRe  = regexp.MustCompile(`unknown directive "(stream|ssl_preread)"`)
)

// nginxSite is the input every managed nginx file is rendered from.
type nginxSite struct {
	options   DeploymentOptions
	panelPort int
	subPort   int
	subPaths  []string
	tlsPort   int
	frontPort int
	ipv6      bool
}

func (site nginxSite) domains() []string {
	result := make([]string, 0, 3)
	for _, domain := range []string{site.options.PanelDomain, site.options.SubscriptionDomain, site.options.InboundDomain} {
		if !slices.Contains(result, domain) {
			result = append(result, domain)
		}
	}
	return result
}

func (site nginxSite) servesPanelOrSub(domain string) bool {
	return site.options.Nginx && (domain == site.options.PanelDomain || domain == site.options.SubscriptionDomain)
}

// tlsDomains get nginx's internal TLS server; a name without a certificate yet falls through to the front.
func (site nginxSite) tlsDomains() []string {
	var result []string
	for _, domain := range site.domains() {
		if site.servesPanelOrSub(domain) && deploymentCertificateReady(domain) {
			result = append(result, domain)
		}
	}
	return result
}

func deploymentCertificateReady(domain string) bool {
	cert, key := deploymentCertificatePaths(domain)
	_, certErr := os.Stat(cert)
	_, keyErr := os.Stat(key)
	return certErr == nil && keyErr == nil
}

func (site nginxSite) renderHTTP() string {
	var result strings.Builder
	tlsDomains := site.tlsDomains()
	for _, domain := range site.domains() {
		result.WriteString("server {\n listen 80;\n")
		if site.ipv6 {
			result.WriteString(" listen [::]:80;\n")
		}
		fmt.Fprintf(&result, " server_name %s;\n location ^~ /.well-known/acme-challenge/ { root %s; }\n", domain, deploymentWebroot)
		switch {
		case slices.Contains(tlsDomains, domain):
			result.WriteString(" location / { return 301 https://$host$request_uri; }\n}\n")
		case site.servesPanelOrSub(domain):
			result.WriteString(" location / { return 503; }\n}\n")
		default:
			result.WriteString(" location / { return 404; }\n}\n")
		}
	}
	forwarded := "proxy_set_header Host $host; proxy_set_header X-Forwarded-Proto $scheme; proxy_set_header X-Real-IP $remote_addr; proxy_set_header X-Forwarded-For $remote_addr;"
	for _, domain := range tlsDomains {
		cert, key := deploymentCertificatePaths(domain)
		fmt.Fprintf(&result, "server {\n listen 127.0.0.1:%d ssl proxy_protocol;\n server_name %s;\n set_real_ip_from 127.0.0.1;\n real_ip_header proxy_protocol;\n", site.tlsPort, domain)
		fmt.Fprintf(&result, " ssl_certificate %s;\n ssl_certificate_key %s;\n ssl_protocols TLSv1.2 TLSv1.3;\n", cert, key)
		if domain == site.options.SubscriptionDomain {
			for _, path := range site.subPaths {
				fmt.Fprintf(&result, " location ^~ %s { proxy_pass http://127.0.0.1:%d; %s }\n", path, site.subPort, forwarded)
			}
		}
		if domain == site.options.PanelDomain {
			fmt.Fprintf(&result, " location / { proxy_pass http://127.0.0.1:%d; proxy_http_version 1.1; %s proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection \"upgrade\"; }\n", site.panelPort, forwarded)
		} else {
			result.WriteString(" location / { return 404; }\n")
		}
		result.WriteString("}\n")
	}
	return result.String()
}

// renderStream is the body of the stream{} block: panel/sub names go to the internal TLS
// server, everything else (inbound domain, REALITY SNIs, no SNI) to the 443 front inbound.
func (site nginxSite) renderStream() string {
	var result strings.Builder
	result.WriteString("map $ssl_preread_server_name $x_ui_sni_upstream {\n hostnames;\n")
	for _, domain := range site.tlsDomains() {
		fmt.Fprintf(&result, " %s 127.0.0.1:%d;\n", domain, site.tlsPort)
	}
	if !site.servesPanelOrSub(site.options.InboundDomain) {
		fmt.Fprintf(&result, " %s 127.0.0.1:%d;\n", site.options.InboundDomain, site.frontPort)
	}
	fmt.Fprintf(&result, " default 127.0.0.1:%d;\n}\nserver {\n listen 443;\n", site.frontPort)
	if site.ipv6 {
		result.WriteString(" listen [::]:443;\n")
	}
	result.WriteString(" ssl_preread on;\n proxy_pass $x_ui_sni_upstream;\n proxy_protocol on;\n proxy_connect_timeout 5s;\n}\n")
	return result.String()
}

// files renders the managed nginx files; a nil content removes that file.
func (site nginxSite) files(previous map[string][]byte, routerIncludedElsewhere bool) (map[string][]byte, error) {
	main := previous[nginxMainConfPath]
	if main == nil {
		return nil, fmt.Errorf("%s not found: install nginx from the distribution packages", nginxMainConfPath)
	}
	hadRouterBlock := strings.Contains(string(main), nginxRouterBegin)
	main, err := nginxMainWithRouter(main, site.options.Nginx && !routerIncludedElsewhere)
	if err != nil {
		return nil, err
	}
	files := map[string][]byte{nginxSiteConfPath: []byte(site.renderHTTP()), nginxMainConfPath: main}
	switch {
	case site.options.Nginx:
		files[nginxStreamConfPath] = []byte(site.renderStream())
	case previous[nginxStreamConfPath] != nil && !hadRouterBlock:
		files[nginxStreamConfPath] = []byte("# x-ui SNI router is disabled\n")
	default:
		files[nginxStreamConfPath] = nil
	}
	return files, nil
}

// nginxMainWithRouter drops x-ui's marked stream block from nginx.conf and re-adds it when enabled,
// so repeated runs never stack blocks and other contexts in nginx.conf stay untouched.
func nginxMainWithRouter(main []byte, enabled bool) ([]byte, error) {
	text := string(main)
	if begin := strings.Index(text, nginxRouterBegin); begin >= 0 {
		end := strings.Index(text[begin:], nginxRouterEnd)
		if end < 0 {
			return nil, fmt.Errorf("%s has %q without %q: restore the block or remove it, then apply again", nginxMainConfPath, nginxRouterBegin, nginxRouterEnd)
		}
		stop := begin + end + len(nginxRouterEnd)
		if stop < len(text) && text[stop] == '\n' {
			stop++
		}
		text = text[:begin] + text[stop:]
	}
	if enabled {
		if text != "" && !strings.HasSuffix(text, "\n") {
			text += "\n"
		}
		text += nginxRouterBegin + "\nstream { include " + nginxStreamConfPath + "; }\n" + nginxRouterEnd + "\n"
	}
	return []byte(text), nil
}

// nginxInspection describes the parts of the live nginx config that x-ui does not manage.
type nginxInspection struct {
	foreignStream  bool
	includesRouter bool
}

// inspectNginx reads `nginx -T` and refuses when another nginx server already listens on 443.
func inspectNginx(ctx context.Context) (nginxInspection, error) {
	var result nginxInspection
	output, err := exec.CommandContext(ctx, "nginx", "-T").CombinedOutput()
	if err != nil {
		return result, fmt.Errorf("the current nginx configuration is invalid, fix it first: %s (%w)", output, err)
	}
	dump := string(output)
	headers := nginxDumpSectionRe.FindAllStringSubmatchIndex(dump, -1)
	for i, header := range headers {
		file := dump[header[2]:header[3]]
		bodyEnd := len(dump)
		if i+1 < len(headers) {
			bodyEnd = headers[i+1][0]
		}
		if isManagedNginxFile(file) {
			continue
		}
		body := dump[header[1]:bodyEnd]
		if file == nginxMainConfPath {
			stripped, err := nginxMainWithRouter([]byte(body), false)
			if err != nil {
				return result, err
			}
			body = string(stripped)
		}
		body = stripNginxComments(body)
		for _, match := range nginxListenRe.FindAllStringSubmatch(body, -1) {
			if nginxListenPort(match[1]) == 443 {
				return result, fmt.Errorf("nginx already listens on port 443 in %s (listen %s): the SNI router needs port 443 for itself; disable that server or move its site behind the router, then apply again", file, match[1])
			}
		}
		if nginxStreamBlockRe.MatchString(body) {
			result.foreignStream = true
		}
		if strings.Contains(body, nginxStreamConfPath) {
			result.includesRouter = true
		}
	}
	if result.foreignStream && !result.includesRouter {
		return result, fmt.Errorf("nginx already has a stream {} block that x-ui does not manage: add \"include %s;\" inside it, then apply again", nginxStreamConfPath)
	}
	return result, nil
}

func isManagedNginxFile(file string) bool {
	return file == nginxStreamConfPath || (strings.HasPrefix(filepath.Base(file), "x-ui") && filepath.Dir(file) == filepath.Dir(nginxSiteConfPath))
}

func stripNginxComments(body string) string {
	lines := strings.Split(body, "\n")
	for i, line := range lines {
		if before, _, found := strings.Cut(line, "#"); found {
			lines[i] = before
		}
	}
	return strings.Join(lines, "\n")
}

// nginxListenPort reads the port of a listen directive's address; nginx defaults to 80.
func nginxListenPort(address string) int {
	switch {
	case strings.HasPrefix(address, "unix:"):
		return 0
	case strings.HasPrefix(address, "["):
		_, port, found := strings.Cut(address, "]:")
		if !found {
			return 80
		}
		address = port
	case strings.Contains(address, ":"):
		address = address[strings.LastIndex(address, ":")+1:]
	}
	port, err := strconv.Atoi(address)
	if err != nil {
		return 80
	}
	return port
}

// tcpPortListeners names the processes listening on a TCP port, read from /proc without ss/lsof.
func tcpPortListeners(port int) ([]string, error) {
	inodes := map[string]bool{}
	for _, table := range []string{"/proc/net/tcp", "/proc/net/tcp6"} {
		data, err := os.ReadFile(table)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return nil, err
		}
		for _, line := range strings.Split(string(data), "\n")[1:] {
			fields := strings.Fields(line)
			if len(fields) < 10 || fields[3] != "0A" {
				continue
			}
			_, portHex, _ := strings.Cut(fields[1], ":")
			if value, err := strconv.ParseUint(portHex, 16, 16); err == nil && int(value) == port {
				inodes["socket:["+fields[9]+"]"] = true
			}
		}
	}
	if len(inodes) == 0 {
		return nil, nil
	}
	var names []string
	processes, err := os.ReadDir("/proc")
	if err != nil {
		return nil, err
	}
	for _, process := range processes {
		if _, err := strconv.Atoi(process.Name()); err != nil {
			continue
		}
		fdDir := filepath.Join("/proc", process.Name(), "fd")
		fds, err := os.ReadDir(fdDir)
		if err != nil {
			continue
		}
		for _, fd := range fds {
			if link, err := os.Readlink(filepath.Join(fdDir, fd.Name())); err == nil && inodes[link] {
				comm, _ := os.ReadFile(filepath.Join("/proc", process.Name(), "comm"))
				if name := strings.TrimSpace(string(comm)); !slices.Contains(names, name) {
					names = append(names, name)
				}
				break
			}
		}
	}
	if len(names) == 0 {
		names = append(names, "an unidentified process")
	}
	return names, nil
}

func requireNginxPort(port int, purpose string) error {
	holders, err := tcpPortListeners(port)
	if err != nil {
		return err
	}
	for _, holder := range holders {
		if holder != "nginx" {
			return fmt.Errorf("port %d is in use by %s; nginx needs it for %s. Stop or move that service first", port, strings.Join(holders, ", "), purpose)
		}
	}
	return nil
}

// nginxRouterPorts returns the stored loopback ports of the router, allocating a missing one once.
func (s *SettingService) nginxRouterPorts(panelPort, subPort int) (int, int, error) {
	frontPort, err := s.getInt("nginxFrontPort")
	if err != nil {
		return 0, 0, err
	}
	tlsPort, err := s.getInt("nginxTlsPort")
	if err != nil {
		return 0, 0, err
	}
	if frontPort == panelPort || frontPort == subPort {
		return 0, 0, fmt.Errorf("the panel or subscription port %d is the 443 front port; choose another panel port", frontPort)
	}
	var inboundPorts []int
	if err := database.GetDB().Model(&model.Inbound{}).Where("node_id IS NULL OR node_id = 0").Pluck("port", &inboundPorts).Error; err != nil {
		return 0, 0, err
	}
	taken := map[int]bool{panelPort: true, subPort: true}
	for _, port := range inboundPorts {
		taken[port] = true
	}
	if frontPort == 0 {
		if frontPort, err = allocateLoopbackPort(taken); err != nil {
			return 0, 0, err
		}
	}
	taken[frontPort] = true
	if tlsPort != 0 && !taken[tlsPort] && requireNginxPort(tlsPort, "") == nil {
		return tlsPort, frontPort, nil
	}
	tlsPort, err = allocateLoopbackPort(taken)
	return tlsPort, frontPort, err
}

func allocateLoopbackPort(taken map[int]bool) (int, error) {
	for range 200 {
		port := nginxRouterPortBase + rand.IntN(10000)
		if taken[port] {
			continue
		}
		listener, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
		if err != nil {
			continue
		}
		_ = listener.Close()
		return port, nil
	}
	return 0, errors.New("no free loopback port for the nginx router")
}

func hostHasIPv6() bool {
	_, err := os.Stat("/proc/net/if_inet6")
	return err == nil
}

// readNginxFiles snapshots files for rollback; an absent file maps to nil.
func readNginxFiles(paths []string) (map[string][]byte, error) {
	result := make(map[string][]byte, len(paths))
	for _, path := range paths {
		content, err := os.ReadFile(path)
		switch {
		case os.IsNotExist(err):
			result[path] = nil
		case err != nil:
			return nil, err
		case content == nil:
			result[path] = []byte{}
		default:
			result[path] = content
		}
	}
	return result, nil
}

func writeNginxFiles(files map[string][]byte) error {
	var result error
	for path, content := range files {
		if content == nil {
			if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
				result = errors.Join(result, err)
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			result = errors.Join(result, err)
			continue
		}
		result = errors.Join(result, os.WriteFile(path, content, 0o644))
	}
	return result
}

// applyNginxFiles writes files, then nginx -t and reload; any failure puts the previous files back.
func applyNginxFiles(ctx context.Context, files map[string][]byte) error {
	paths := make([]string, 0, len(files))
	for path := range files {
		paths = append(paths, path)
	}
	previous, err := readNginxFiles(paths)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	if err := writeNginxFiles(files); err != nil {
		return errors.Join(err, writeNginxFiles(previous))
	}
	if output, err := exec.CommandContext(ctx, "nginx", "-t").CombinedOutput(); err != nil {
		if nginxMissingModRe.Match(output) {
			err = fmt.Errorf("nginx has no stream/ssl_preread module (Debian/Ubuntu: apt install libnginx-mod-stream): %w", err)
		}
		return errors.Join(fmt.Errorf("nginx rejected configuration: %s (%w)", output, err), writeNginxFiles(previous))
	}
	if err := reloadNginx(ctx); err != nil {
		restoreErr := writeNginxFiles(previous)
		_ = reloadNginx(ctx)
		return errors.Join(err, restoreErr)
	}
	return nil
}

// reloadNginx reloads a running nginx or starts a stopped one; without systemd it signals nginx itself.
func reloadNginx(ctx context.Context) error {
	if _, err := os.Stat("/run/systemd/system"); err == nil {
		if output, err := exec.CommandContext(ctx, "systemctl", "reload-or-restart", "nginx").CombinedOutput(); err != nil {
			return fmt.Errorf("nginx reload failed: %s (%w)", output, err)
		}
		return nil
	}
	reloadOutput, err := exec.CommandContext(ctx, "nginx", "-s", "reload").CombinedOutput()
	if err == nil {
		return nil
	}
	if startOutput, startErr := exec.CommandContext(ctx, "nginx").CombinedOutput(); startErr != nil {
		return fmt.Errorf("nginx reload failed: %s; start failed: %s (%w)", reloadOutput, startOutput, startErr)
	}
	return nil
}
