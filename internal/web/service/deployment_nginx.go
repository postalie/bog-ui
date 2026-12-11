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
	nginxSiteRoutesDir  = "/etc/nginx/x-ui-sni.d"
	nginxMainConfPath   = "/etc/nginx/nginx.conf"
	nginxRouterBegin    = "# BEGIN x-ui SNI router (managed by x-ui, do not edit)"
	nginxRouterEnd      = "# END x-ui SNI router"
	deploymentWebroot   = "/var/lib/x-ui/acme"
	nginxBackupDir      = "/var/lib/x-ui/nginx-backup"
	nginxMovedMarker    = "x-ui moved behind its 443 router:"
	nginxRouterPortBase = 20000
)

var (
	managedNginxPaths  = []string{nginxSiteConfPath, nginxStreamConfPath, nginxMainConfPath}
	nginxMissingModRe  = regexp.MustCompile(`unknown directive "(stream|ssl_preread)"`)
	nginxMissingCertRe = regexp.MustCompile(`cannot load certificate(?: key)? "([^"]+)"`)
	nginxMovedListenRe = regexp.MustCompile(`# ` + nginxMovedMarker + `[^\n]*\n\s*listen 127\.0\.0\.1:(\d+) `)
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
	// sitesPort serves the foreign nginx sites moved off :443; siteNames are routed to it.
	sitesPort    int
	siteNames    []string
	foreignFiles map[string][]byte
	// inboundRoutes are this server's inbounds behind the router, reached by their own TLS names.
	inboundRoutes []nginxInboundRoute
}

func (site nginxSite) domains() []string {
	result := make([]string, 0, 3)
	for _, domain := range []string{site.options.PanelDomain, site.options.SubscriptionDomain, site.options.InboundDomain} {
		if domain != "" && !slices.Contains(result, domain) {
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

// renderStream is the body of the stream{} block: panel/sub names go to the internal TLS server,
// names other programs route in nginxSiteRoutesDir to theirs, the rest to the 443 front inbound.
func (site nginxSite) renderStream() string {
	var result strings.Builder
	result.WriteString("map $ssl_preread_server_name $x_ui_sni_upstream {\n hostnames;\n")
	var claimed []string
	route := func(name string, port int) {
		if name == "" || slices.Contains(claimed, name) {
			return
		}
		claimed = append(claimed, name)
		fmt.Fprintf(&result, " %s 127.0.0.1:%d;\n", name, port)
	}
	for _, domain := range site.tlsDomains() {
		route(domain, site.tlsPort)
	}
	for _, inbound := range site.inboundRoutes {
		route(inbound.name, inbound.port)
	}
	if !site.servesPanelOrSub(site.options.InboundDomain) {
		route(site.options.InboundDomain, site.frontPort)
	}
	for _, name := range site.siteNames {
		if !slices.Contains(site.domains(), name) {
			route(name, site.sitesPort)
		}
	}
	// A second map lets other programs add names without conflicting with x-ui's: x-ui's win.
	fmt.Fprintf(&result, " default $x_ui_sni_site;\n}\nmap $ssl_preread_server_name $x_ui_sni_site {\n hostnames;\n include %s/*.conf;\n", nginxSiteRoutesDir)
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
	if edited, ok := site.foreignFiles[nginxMainConfPath]; ok {
		main = edited
	}
	if main == nil {
		return nil, fmt.Errorf("%s not found: install nginx from the distribution packages", nginxMainConfPath)
	}
	hadRouterBlock := strings.Contains(string(main), nginxRouterBegin)
	main, err := nginxMainWithRouter(main, site.options.Nginx && !routerIncludedElsewhere)
	if err != nil {
		return nil, err
	}
	files := map[string][]byte{}
	for path, content := range site.foreignFiles {
		files[path] = content
	}
	files[nginxSiteConfPath], files[nginxMainConfPath] = []byte(site.renderHTTP()), main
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

// nginxInspection is what the router has to fit around in the live nginx config: a foreign
// stream block, http servers that held port 443 (now moved behind the router) and their names.
type nginxInspection struct {
	foreignStream  bool
	includesRouter bool
	edits          map[string][]nginxEdit
	sitesPort      int
	siteNames      []string
}

// nginxListen is a parsed listen directive of a foreign http or stream server.
type nginxListen struct {
	statement nginxStatement
	address   string
	params    []string
}

func (listen nginxListen) ipv6() bool { return strings.HasPrefix(listen.address, "[") }

func (listen nginxListen) local() bool {
	return strings.HasPrefix(listen.address, "unix:") || strings.HasPrefix(listen.address, "127.") ||
		strings.HasPrefix(listen.address, "[::1]") || strings.HasPrefix(listen.address, "localhost")
}

func (listen nginxListen) udp() bool { return slices.Contains(listen.params, "quic") }

// testNginx runs nginx -t. Tolerated: an IPv6 listen on a host without IPv6 (inspection disables it)
// and a missing certificate that only x-ui's own site file uses (it is rewritten without it).
func testNginx(ctx context.Context, ipv6 bool) error {
	output, err := exec.CommandContext(ctx, "nginx", "-t").CombinedOutput()
	if err == nil || (!ipv6 && strings.Contains(string(output), "Address family not supported")) {
		return nil
	}
	if match := nginxMissingCertRe.FindSubmatch(output); match != nil {
		if managed, readErr := os.ReadFile(nginxSiteConfPath); readErr == nil && strings.Contains(string(managed), string(match[1])) {
			return nil
		}
	}
	return fmt.Errorf("the current nginx configuration is invalid, fix it first: %s (%w)", output, err)
}

// inspectNginx plans how the router fits the live config: http servers on public :443 move to
// 127.0.0.1:sitesPort behind the router, and IPv6 listens are disabled on a host without IPv6.
func inspectNginx(ctx context.Context, router bool, sitesPort int, ipv6 bool, ours []string, takePort func() (int, error)) (nginxInspection, error) {
	result := nginxInspection{edits: map[string][]nginxEdit{}, sitesPort: sitesPort}
	if err := testNginx(ctx, ipv6); err != nil {
		return result, err
	}
	cfg, err := loadNginxConfig(nginxMainConfPath)
	if err != nil {
		return result, fmt.Errorf("reading the nginx configuration: %w", err)
	}
	if result.sitesPort == 0 {
		result.sitesPort = movedSitesPort(cfg)
		sitesPort = result.sitesPort
	}
	routerStart, routerEnd := nginxRouterRange(cfg.Files[nginxMainConfPath])
	foreign := func(file string, offset int) bool {
		return !isManagedNginxFile(file) && (file != nginxMainConfPath || offset < routerStart || offset >= routerEnd)
	}
	for _, block := range cfg.Blocks {
		if block.Name == "stream" && foreign(block.File, block.Start) {
			result.foreignStream = true
		}
	}
	for _, statement := range cfg.Statements {
		if statement.Words[0] == "include" && len(statement.Words) > 1 && statement.Words[1] == nginxStreamConfPath && foreign(statement.File, statement.Start) {
			result.includesRouter = true
		}
	}
	if router && result.foreignStream && !result.includesRouter {
		return result, fmt.Errorf("nginx already has a stream {} block that x-ui does not manage: add \"include %s;\" inside it, then apply again", nginxStreamConfPath)
	}

	type serverPlan struct {
		block      int
		statements []nginxStatement
		listens    []nginxListen
		moved      []nginxListen
		adopted    bool
	}
	var servers []serverPlan
	for id, block := range cfg.Blocks {
		if block.Name != "server" || !foreign(block.File, block.Start) {
			continue
		}
		plan := serverPlan{block: id, statements: cfg.blockStatements(id)}
		for _, statement := range plan.statements {
			if statement.Words[0] != "listen" || len(statement.Words) < 2 || !foreign(statement.File, statement.Start) {
				continue
			}
			listen := nginxListen{statement: statement, address: statement.Words[1], params: statement.Words[2:]}
			plan.listens = append(plan.listens, listen)
			switch {
			case sitesPort > 0 && listen.address == "127.0.0.1:"+strconv.Itoa(sitesPort):
				plan.adopted = true
			case router && nginxListenPort(listen.address) == 443 && !listen.local() && !listen.udp():
				if block.inStream() {
					return result, fmt.Errorf("an nginx stream server in %s already listens on port 443 (listen %s): the SNI router needs port 443; remove that server, then apply again", statement.File, listen.address)
				}
				plan.moved = append(plan.moved, listen)
			}
		}
		servers = append(servers, plan)
	}

	for _, plan := range servers {
		if len(plan.moved) > 0 && result.sitesPort == 0 {
			if result.sitesPort, err = takePort(); err != nil {
				return result, err
			}
		}
		movedStatement := map[int]bool{}
		for i, listen := range plan.moved {
			movedStatement[listen.statement.Start] = true
			lines := []string{"# " + nginxMovedMarker + " " + cfg.statementText(listen.statement)}
			if i == 0 {
				directive := []string{"listen", "127.0.0.1:" + strconv.Itoa(result.sitesPort)}
				for _, param := range []string{"ssl", "http2"} {
					if slices.ContainsFunc(plan.moved, func(moved nginxListen) bool { return slices.Contains(moved.params, param) }) {
						directive = append(directive, param)
					}
				}
				lines = append(lines, strings.Join(append(directive, "proxy_protocol"), " ")+";")
				if !cfg.hasDirective(plan.statements, "real_ip_header") {
					lines = append(lines, "set_real_ip_from 127.0.0.1;", "real_ip_header proxy_protocol;")
				}
			}
			result.edits[listen.statement.File] = append(result.edits[listen.statement.File], cfg.replaceStatement(listen.statement, lines))
		}
		if !ipv6 {
			for _, listen := range plan.listens {
				if !listen.ipv6() || movedStatement[listen.statement.Start] {
					continue
				}
				lines := []string{"# x-ui disabled, no IPv6 on this host: " + cfg.statementText(listen.statement)}
				port := strconv.Itoa(nginxListenPort(listen.address))
				if !slices.ContainsFunc(plan.listens, func(other nginxListen) bool {
					return !other.ipv6() && strconv.Itoa(nginxListenPort(other.address)) == port
				}) {
					params := slices.DeleteFunc(slices.Clone(listen.params), func(param string) bool { return strings.HasPrefix(param, "ipv6only") })
					lines = append(lines, strings.Join(append([]string{"listen", port}, params...), " ")+";")
				}
				result.edits[listen.statement.File] = append(result.edits[listen.statement.File], cfg.replaceStatement(listen.statement, lines))
			}
		}
		if len(plan.moved) == 0 && !plan.adopted {
			continue
		}
		for _, name := range appendServerNames(nil, plan.statements) {
			if !slices.Contains(ours, name) && !slices.Contains(result.siteNames, name) {
				result.siteNames = append(result.siteNames, name)
			}
		}
	}
	return result, nil
}

// movedSitesPort finds the port of sites an earlier install moved off :443, for a panel whose
// database was reset since; 0 when there are none.
func movedSitesPort(cfg *nginxConfig) int {
	for path, content := range cfg.Files {
		if isManagedNginxFile(path) {
			continue
		}
		if match := nginxMovedListenRe.FindSubmatch(content); match != nil {
			if port, err := strconv.Atoi(string(match[1])); err == nil {
				return port
			}
		}
	}
	return 0
}

// nginxRouterRange is the byte range of x-ui's marked stream block in nginx.conf, or (0, 0).
func nginxRouterRange(main []byte) (int, int) {
	text := string(main)
	begin := strings.Index(text, nginxRouterBegin)
	if begin < 0 {
		return 0, 0
	}
	end := strings.Index(text[begin:], nginxRouterEnd)
	if end < 0 {
		return begin, len(text)
	}
	return begin, begin + end + len(nginxRouterEnd)
}

// foreignNginxFiles applies the inspection's edits to the current file contents.
func (inspection nginxInspection) foreignNginxFiles() (map[string][]byte, error) {
	files := map[string][]byte{}
	for path, edits := range inspection.edits {
		content, err := os.ReadFile(path)
		if err != nil {
			return nil, err
		}
		files[path] = applyNginxEdits(content, edits)
	}
	return files, nil
}

// backupNginxFiles keeps the first original of every foreign file x-ui edits, outside nginx's includes.
func backupNginxFiles(paths []string) error {
	for _, path := range paths {
		backup := filepath.Join(nginxBackupDir, strings.ReplaceAll(strings.TrimPrefix(path, "/"), "/", "__"))
		if _, err := os.Stat(backup); err == nil {
			continue
		}
		content, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if err := os.MkdirAll(nginxBackupDir, 0o700); err != nil {
			return err
		}
		if err := os.WriteFile(backup, content, 0o600); err != nil {
			return err
		}
	}
	return nil
}

func isManagedNginxFile(file string) bool {
	return file == nginxStreamConfPath || (strings.HasPrefix(filepath.Base(file), "x-ui") && filepath.Dir(file) == filepath.Dir(nginxSiteConfPath))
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
// unidentified reports sockets whose process could not be read: the panel's systemd sandbox has no
// CAP_SYS_PTRACE, so the fds of processes holding more capabilities (nginx's master) stay hidden.
func tcpPortListeners(port int) (holders []portHolder, unidentified bool, err error) {
	inodes := map[string]bool{}
	for _, table := range []string{"/proc/net/tcp", "/proc/net/tcp6"} {
		data, err := os.ReadFile(table)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return nil, false, err
		}
		for _, line := range strings.Split(string(data), "\n")[1:] {
			fields := strings.Fields(line)
			if len(fields) < 10 || fields[3] != "0A" {
				continue
			}
			_, portHex, _ := strings.Cut(fields[1], ":")
			if value, err := strconv.ParseUint(portHex, 16, 16); err == nil && int(value) == port {
				inodes["socket:["+fields[9]+"]"] = false
			}
		}
	}
	if len(inodes) == 0 {
		return nil, false, nil
	}
	processes, err := os.ReadDir("/proc")
	if err != nil {
		return nil, false, err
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
			link, err := os.Readlink(filepath.Join(fdDir, fd.Name()))
			if _, listening := inodes[link]; err != nil || !listening {
				continue
			}
			inodes[link] = true
			pid, _ := strconv.Atoi(process.Name())
			if !slices.ContainsFunc(holders, func(h portHolder) bool { return h.pid == pid }) {
				comm, _ := os.ReadFile(filepath.Join("/proc", process.Name(), "comm"))
				holders = append(holders, portHolder{pid: pid, name: strings.TrimSpace(string(comm))})
			}
		}
	}
	for _, found := range inodes {
		unidentified = unidentified || !found
	}
	return holders, unidentified, nil
}

// portHolder is a process listening on a port.
type portHolder struct {
	pid  int
	name string
}

// describe names the holder for an error: a second nginx (in Docker, or started by hand) is
// named as such, since "nginx" alone reads as the one x-ui manages.
func (h portHolder) describe() string {
	cgroup, _ := os.ReadFile(fmt.Sprintf("/proc/%d/cgroup", h.pid))
	inContainer := strings.Contains(string(cgroup), "docker") || strings.Contains(string(cgroup), "containerd")
	switch {
	case h.name == "docker-proxy":
		return fmt.Sprintf("docker-proxy (pid %d: a Docker container publishes this port; docker ps shows which)", h.pid)
	case inContainer:
		return fmt.Sprintf("%s (pid %d) inside a Docker container (docker ps shows which)", h.name, h.pid)
	case h.name == "nginx":
		return fmt.Sprintf("another nginx (pid %d), not this system's nginx service", h.pid)
	}
	return fmt.Sprintf("%s (pid %d)", h.name, h.pid)
}

// systemNginx reports whether pid belongs to the nginx service x-ui manages: its master (from the
// pid file) or one of the master's workers.
func systemNginx(pid int) bool {
	master := systemNginxMaster()
	if master == 0 {
		return false
	}
	return pid == master || parentPID(pid) == master
}

func parentPID(pid int) int {
	status, err := os.ReadFile(fmt.Sprintf("/proc/%d/status", pid))
	if err != nil {
		return 0
	}
	for _, line := range strings.Split(string(status), "\n") {
		if value, ok := strings.CutPrefix(line, "PPid:"); ok {
			parent, _ := strconv.Atoi(strings.TrimSpace(value))
			return parent
		}
	}
	return 0
}

// systemNginxMaster is the live master pid of the nginx service, from its pid file; 0 when it is down.
func systemNginxMaster() int {
	pidFile := "/run/nginx.pid"
	if cfg, err := loadNginxConfig(nginxMainConfPath); err == nil {
		for _, statement := range cfg.Statements {
			if statement.Block == -1 && statement.Words[0] == "pid" && len(statement.Words) > 1 {
				pidFile = statement.Words[1]
			}
		}
	}
	raw, err := os.ReadFile(pidFile)
	if err != nil {
		return 0
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(raw)))
	if err != nil {
		return 0
	}
	comm, err := os.ReadFile(fmt.Sprintf("/proc/%d/comm", pid))
	if err != nil || strings.TrimSpace(string(comm)) != "nginx" {
		return 0
	}
	return pid
}

func requireNginxPort(port int, purpose string) error {
	holders, unidentified, err := tcpPortListeners(port)
	if err != nil {
		return err
	}
	var foreign []string
	for _, holder := range holders {
		parent := parentPID(holder.pid)
		if systemNginx(holder.pid) || slices.ContainsFunc(holders, func(h portHolder) bool { return h.pid == parent }) {
			continue
		}
		foreign = append(foreign, holder.describe())
	}
	if unidentified && !nginxListensOn(port) {
		foreign = append(foreign, "an unidentified process")
	}
	if len(foreign) > 0 {
		return fmt.Errorf("port %d is in use by %s; nginx needs it for %s. Stop or move that service first", port, strings.Join(foreign, ", "), purpose)
	}
	return nil
}

// nginxListensOn reports whether a running nginx service is configured to listen on port, which then
// holds it: nginx cannot run with a listen it failed to bind.
func nginxListensOn(port int) bool {
	if systemNginxMaster() == 0 {
		return false
	}
	cfg, err := loadNginxConfig(nginxMainConfPath)
	if err != nil {
		return false
	}
	return slices.ContainsFunc(cfg.Statements, func(statement nginxStatement) bool {
		return statement.Words[0] == "listen" && len(statement.Words) > 1 && nginxListenPort(statement.Words[1]) == port
	})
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
	sitesPort, err := s.getInt("nginxSitesPort")
	if err != nil {
		return 0, 0, err
	}
	taken := map[int]bool{panelPort: true, subPort: true, sitesPort: true}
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

// allocateSitesPort picks the loopback port the foreign sites moved off :443 listen on.
func allocateSitesPort(used ...int) (int, error) {
	var inboundPorts []int
	if err := database.GetDB().Model(&model.Inbound{}).Where("node_id IS NULL OR node_id = 0").Pluck("port", &inboundPorts).Error; err != nil {
		return 0, err
	}
	taken := map[int]bool{}
	for _, port := range append(inboundPorts, used...) {
		taken[port] = true
	}
	return allocateLoopbackPort(taken)
}

func allocateLoopbackPort(taken map[int]bool) (int, error) {
	for range 200 {
		port := nginxRouterPortBase + rand.IntN(10000)
		if taken[port] {
			continue
		}
		listener, err := (&net.ListenConfig{}).Listen(context.Background(), "tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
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
