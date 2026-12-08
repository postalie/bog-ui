package service

import (
	"context"
	"errors"
	"fmt"
	"net/mail"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"gorm.io/gorm"

	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
)

var (
	deploymentDomainPattern = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$`)
	deploymentLock          sync.Mutex
)

type DeploymentOptions struct {
	PanelDomain        string `json:"panelDomain"`
	SubscriptionDomain string `json:"subscriptionDomain"`
	InboundDomain      string `json:"inboundDomain"`
	Nginx              bool   `json:"nginx"`
	Email              string `json:"email"`
}

func ValidDeploymentDomain(domain string) bool {
	return len(domain) <= 253 && deploymentDomainPattern.MatchString(domain)
}

func (options *DeploymentOptions) Validate() error {
	options.PanelDomain = strings.ToLower(strings.TrimSpace(options.PanelDomain))
	options.SubscriptionDomain = strings.ToLower(strings.TrimSpace(options.SubscriptionDomain))
	options.InboundDomain = strings.ToLower(strings.TrimSpace(options.InboundDomain))
	if options.RouterOnly() {
		if !options.Nginx || options.SubscriptionDomain != "" {
			return fmt.Errorf("without a panel domain only the nginx router is set up: give an inbound domain and enable nginx")
		}
		if !ValidDeploymentDomain(options.InboundDomain) {
			return fmt.Errorf("invalid domain %q: enter a hostname without scheme, path or port", options.InboundDomain)
		}
		return options.validateEmail()
	}
	if options.SubscriptionDomain == "" {
		options.SubscriptionDomain = options.PanelDomain
	}
	if options.InboundDomain == "" {
		options.InboundDomain = options.PanelDomain
	}
	for _, domain := range []string{options.PanelDomain, options.SubscriptionDomain, options.InboundDomain} {
		if !ValidDeploymentDomain(domain) {
			return fmt.Errorf("invalid domain %q: enter a hostname without scheme, path or port", domain)
		}
	}
	return options.validateEmail()
}

func (options *DeploymentOptions) validateEmail() error {
	if options.Email != "" {
		address, err := mail.ParseAddress(options.Email)
		if err != nil || address.Address != options.Email {
			return fmt.Errorf("invalid ACME email")
		}
	}
	return nil
}

// RouterOnly is a node's deployment: nginx routes :443 to its inbounds, while the panel and
// subscriptions keep their own listeners, which the master reaches over mTLS.
func (options *DeploymentOptions) RouterOnly() bool {
	return options.PanelDomain == ""
}

func (s *SettingService) GetDeploymentOptions() (DeploymentOptions, error) {
	var options DeploymentOptions
	var err error
	if options.PanelDomain, err = s.GetWebDomain(); err != nil {
		return options, err
	}
	if options.SubscriptionDomain, err = s.GetSubDomain(); err != nil {
		return options, err
	}
	if options.InboundDomain, err = s.getString("inboundDomain"); err != nil {
		return options, err
	}
	if options.Email, err = s.getString("acmeEmail"); err != nil {
		return options, err
	}
	options.Nginx, err = s.getBool("nginxEnabled")
	return options, err
}

func (s *SettingService) ConfigureDeployment(ctx context.Context, options DeploymentOptions) (resultErr error) {
	if runtime.GOOS != "linux" {
		return fmt.Errorf("automatic certificate and nginx management requires Linux")
	}
	deploymentLock.Lock()
	defer deploymentLock.Unlock()
	if err := options.Validate(); err != nil {
		return err
	}
	previous, err := readNginxFiles(managedNginxPaths)
	if err != nil {
		return err
	}
	webroot := options.Nginx || previous[nginxSiteConfPath] != nil
	nginxChanged, fronting := false, false
	defer func() {
		if resultErr != nil && nginxChanged {
			resultErr = errors.Join(resultErr, applyNginxFiles(context.Background(), previous))
		}
		// After nginx is back on its old config, so the core can take 443 again on failure.
		if fronting {
			routerDeploying.Store(false)
			if resultErr != nil {
				restartFrontedInbounds()
			}
		}
	}()
	panelPort, err := s.GetPort()
	if err != nil {
		return err
	}
	subPort, err := s.GetSubPort()
	if err != nil {
		return err
	}
	if panelPort == subPort {
		return fmt.Errorf("panel and subscription listeners require different ports")
	}
	if options.Nginx && (panelPort == 80 || panelPort == 443 || subPort == 80 || subPort == 443) {
		return fmt.Errorf("nginx reserves ports 80/443; choose separate backend ports")
	}
	if options.Nginx {
		conflicts, err := routerPortConflicts()
		if err != nil {
			return err
		}
		if len(conflicts) > 0 {
			return fmt.Errorf("inbounds %s hold TCP port 80 or 443, which nginx needs, and the router cannot route them by TLS name: give them TLS or REALITY with a server name, or move them to another port", strings.Join(conflicts, ", "))
		}
		// TLS and REALITY inbounds on 443 move to loopback ports first, so nginx can take 443.
		if routerFrontsInbounds() {
			fronting = true
			routerDeploying.Store(true)
			restartFrontedInbounds()
		}
	}
	site := nginxSite{options: options, panelPort: panelPort, subPort: subPort, ipv6: hostHasIPv6()}
	for _, get := range []func() (string, error){s.GetSubPath, s.GetSubJsonPath, s.GetSubClashPath} {
		path, err := get()
		if err != nil {
			return err
		}
		if !strings.HasPrefix(path, "/") || strings.ContainsAny(path, " \t\r\n;{}$\\\"#'") {
			return fmt.Errorf("subscription path is not safe for nginx")
		}
		site.subPaths = append(site.subPaths, path)
	}
	routerIncludedElsewhere := false
	if webroot {
		if _, err := exec.LookPath("nginx"); err != nil {
			return fmt.Errorf("install nginx before enabling reverse proxy: %w", err)
		}
		if err := requireNginxPort(80, "ACME HTTP-01 challenges"); err != nil {
			return err
		}
	}
	if options.Nginx {
		if site.tlsPort, site.frontPort, err = s.nginxRouterPorts(panelPort, subPort); err != nil {
			return err
		}
		if site.inboundRoutes, err = nginxInboundRoutes(site.frontPort); err != nil {
			return err
		}
	}
	if webroot {
		sitesPort, err := s.getInt("nginxSitesPort")
		if err != nil {
			return err
		}
		inspection, err := inspectNginx(ctx, options.Nginx, sitesPort, site.ipv6, site.domains(), func() (int, error) {
			return allocateSitesPort(panelPort, subPort, site.tlsPort, site.frontPort)
		})
		if err != nil {
			return err
		}
		routerIncludedElsewhere = inspection.includesRouter
		site.sitesPort, site.siteNames = inspection.sitesPort, inspection.siteNames
		if len(inspection.edits) > 0 {
			if site.foreignFiles, err = inspection.foreignNginxFiles(); err != nil {
				return err
			}
			paths := make([]string, 0, len(site.foreignFiles))
			for path := range site.foreignFiles {
				paths = append(paths, path)
			}
			originals, err := readNginxFiles(paths)
			if err != nil {
				return err
			}
			for path, content := range originals {
				if _, ok := previous[path]; !ok {
					previous[path] = content
				}
			}
			if err := backupNginxFiles(paths); err != nil {
				return err
			}
		}
	}
	if options.Nginx {
		if err := requireNginxPort(443, "the SNI router"); err != nil {
			return err
		}
	}
	applySite := func() error {
		files, err := site.files(previous, routerIncludedElsewhere)
		if err != nil {
			return err
		}
		nginxChanged = true
		return applyNginxFiles(ctx, files)
	}
	if webroot {
		if err := applySite(); err != nil {
			return err
		}
	}
	for _, domain := range site.domains() {
		if _, _, err := issueDeploymentCertificate(ctx, domain, webroot, options.Email); err != nil {
			return err
		}
	}
	if options.Nginx {
		if err := applySite(); err != nil {
			return err
		}
	}
	values := map[string]string{"webDomain": options.PanelDomain, "subDomain": options.SubscriptionDomain, "inboundDomain": options.InboundDomain, "nginxEnabled": fmt.Sprint(options.Nginx), "acmeEmail": options.Email, "subEnable": "true", "subJsonEnable": "true"}
	switch {
	case options.RouterOnly():
		// A node has no panel or subscription domain: one left from an earlier panel install would
		// make its API refuse the node domain with 403 and pass for a panel domain behind nginx.
		values = map[string]string{"inboundDomain": options.InboundDomain, "nginxEnabled": "true", "acmeEmail": options.Email,
			"webDomain": "", "subDomain": ""}
		for _, key := range []string{"webListen", "subListen"} {
			if listen, err := s.getString(key); err == nil && listen == "127.0.0.1" {
				values[key] = ""
			}
		}
		values["nginxFrontPort"] = strconv.Itoa(site.frontPort)
		values["nginxTlsPort"] = strconv.Itoa(site.tlsPort)
		values["nginxSitesPort"] = strconv.Itoa(site.sitesPort)
	case options.Nginx:
		values["webListen"] = "127.0.0.1"
		values["subListen"] = "127.0.0.1"
		values["trustedProxyCIDRs"] = "127.0.0.1/32,::1/128"
		values["webCertFile"] = ""
		values["webKeyFile"] = ""
		values["subCertFile"] = ""
		values["subKeyFile"] = ""
		values["subURI"] = "https://" + options.SubscriptionDomain + site.subPaths[0]
		values["subJsonURI"] = "https://" + options.SubscriptionDomain + site.subPaths[1]
		values["subClashURI"] = "https://" + options.SubscriptionDomain + site.subPaths[2]
		values["nginxFrontPort"] = strconv.Itoa(site.frontPort)
		values["nginxTlsPort"] = strconv.Itoa(site.tlsPort)
		values["nginxSitesPort"] = strconv.Itoa(site.sitesPort)
	default:
		if webroot {
			values["webListen"], values["subListen"] = "", ""
		}
		values["webCertFile"], values["webKeyFile"] = deploymentCertificatePaths(options.PanelDomain)
		values["subCertFile"], values["subKeyFile"] = deploymentCertificatePaths(options.SubscriptionDomain)
		values["subURI"] = ""
		values["subJsonURI"] = ""
		values["subClashURI"] = ""
	}
	return database.GetDB().Transaction(func(tx *gorm.DB) error {
		for key, value := range values {
			var entry model.Setting
			err := tx.Where("key = ?", key).First(&entry).Error
			if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
				return err
			}
			entry.Key, entry.Value = key, value
			if err := tx.Save(&entry).Error; err != nil {
				return err
			}
		}
		return nil
	})
}

// PanelCertificateFiles is the certificate an inbound can reuse from this server. Behind the nginx
// router it is the managed one of the panel's (or node's) domain: a node's own web cert is self-signed.
func (s *SettingService) PanelCertificateFiles() (string, string, error) {
	options, err := s.GetDeploymentOptions()
	if err != nil {
		return "", "", err
	}
	if options.Nginx {
		for _, domain := range []string{options.PanelDomain, options.InboundDomain} {
			if domain != "" && deploymentCertificateReady(domain) {
				certFile, keyFile := deploymentCertificatePaths(domain)
				return certFile, keyFile, nil
			}
		}
	}
	certFile, err := s.GetCertFile()
	if err != nil {
		return "", "", err
	}
	keyFile, err := s.GetKeyFile()
	return certFile, keyFile, err
}

// GetNginxFrontPort is the loopback port the 443 front inbound must listen on; 0 until nginx mode is applied.
func (s *SettingService) GetNginxFrontPort() (int, error) {
	return s.getInt("nginxFrontPort")
}

const (
	nginxStopHook  = "systemctl stop nginx || nginx -s stop"
	nginxStartHook = "systemctl start nginx || nginx"
)

func deploymentCertificatePaths(domain string) (string, string) {
	root := filepath.Join("/etc/letsencrypt/live", domain)
	return filepath.Join(root, "fullchain.pem"), filepath.Join(root, "privkey.pem")
}

func issueDeploymentCertificate(ctx context.Context, domain string, webroot bool, email string) (string, string, error) {
	if !ValidDeploymentDomain(domain) {
		return "", "", fmt.Errorf("invalid certificate domain")
	}
	if _, err := exec.LookPath("certbot"); err != nil {
		return "", "", fmt.Errorf("install certbot before issuing a certificate: %w", err)
	}
	args := []string{"certonly", "--non-interactive", "--agree-tos", "--keep-until-expiring", "--cert-name", domain, "-d", domain}
	if email == "" {
		args = append(args, "--register-unsafely-without-email")
	} else {
		args = append(args, "--email", email)
	}
	ctx, cancel := context.WithTimeout(ctx, 6*time.Minute)
	defer cancel()
	var output []byte
	var err error
	if webroot {
		if err := os.MkdirAll(deploymentWebroot, 0o755); err != nil {
			return "", "", err
		}
		output, err = exec.CommandContext(ctx, "certbot", append(slices.Clone(args), "--webroot", "--webroot-path", deploymentWebroot)...).CombinedOutput()
		if err != nil {
			// Another site may answer for the name on :80; nginx steps aside while certbot binds it.
			standalone := append(slices.Clone(args), "--standalone", "--pre-hook", nginxStopHook, "--post-hook", nginxStartHook)
			retryOutput, retryErr := exec.CommandContext(ctx, "certbot", standalone...).CombinedOutput()
			if retryErr == nil {
				err = nil
			} else {
				output = append(append(output, "\nwith nginx stopped: "...), retryOutput...)
			}
		}
	} else {
		output, err = exec.CommandContext(ctx, "certbot", append(args, "--standalone")...).CombinedOutput()
	}
	if err != nil {
		return "", "", fmt.Errorf("ACME for %s failed: %s (%w)", domain, string(output), err)
	}
	cert, key := deploymentCertificatePaths(domain)
	if _, err := os.Stat(cert); err != nil {
		return "", "", err
	}
	if _, err := os.Stat(key); err != nil {
		return "", "", err
	}
	if err := installCertificateRenewalHook(ctx, domain); err != nil {
		return "", "", err
	}
	return cert, key, nil
}

func installCertificateRenewalHook(ctx context.Context, domain string) error {
	if err := os.MkdirAll("/var/lib/x-ui/managed-certificates", 0o755); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join("/var/lib/x-ui/managed-certificates", domain), nil, 0o600); err != nil {
		return err
	}
	directory := "/etc/letsencrypt/renewal-hooks/deploy"
	if err := os.MkdirAll(directory, 0o755); err != nil {
		return err
	}
	hook := `#!/bin/sh
set -e
domain=${RENEWED_LINEAGE##*/}
[ -f "/var/lib/x-ui/managed-certificates/$domain" ] || exit 0
if systemctl is-active --quiet nginx; then nginx -t && systemctl reload nginx; fi
if systemctl is-active --quiet x-ui; then systemctl kill --kill-whom=main --signal=HUP x-ui; fi
`
	if err := os.WriteFile(filepath.Join(directory, "x-ui"), []byte(hook), 0o755); err != nil {
		return err
	}
	if output, err := exec.CommandContext(ctx, "systemctl", "enable", "--now", "certbot.timer").CombinedOutput(); err != nil {
		return fmt.Errorf("certificate renewal timer failed: %s (%w)", output, err)
	}
	return nil
}
