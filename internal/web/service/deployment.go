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
	if options.Email != "" {
		address, err := mail.ParseAddress(options.Email)
		if err != nil || address.Address != options.Email {
			return fmt.Errorf("invalid ACME email")
		}
	}
	return nil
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
	previousNginx, readErr := os.ReadFile("/etc/nginx/conf.d/x-ui.conf")
	if readErr != nil && !os.IsNotExist(readErr) {
		return readErr
	}
	webroot := options.Nginx || readErr == nil
	nginxChanged := false
	defer func() {
		if resultErr != nil && nginxChanged {
			resultErr = errors.Join(resultErr, applyDeploymentNginxContent(previousNginx))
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
		var count int64
		if err := database.GetDB().Model(&model.Inbound{}).Where("enable = ? AND (node_id IS NULL OR node_id = 0) AND port IN ?", true, []int{80, 443}).Count(&count).Error; err != nil {
			return err
		}
		if count > 0 {
			return fmt.Errorf("move local inbounds off ports 80/443 before enabling nginx")
		}
	}
	paths := make([]string, 0, 3)
	for _, get := range []func() (string, error){s.GetSubPath, s.GetSubJsonPath, s.GetSubClashPath} {
		path, err := get()
		if err != nil {
			return err
		}
		if !strings.HasPrefix(path, "/") || strings.ContainsAny(path, " \t\r\n;{}$\\\"#'") {
			return fmt.Errorf("subscription path is not safe for nginx")
		}
		paths = append(paths, path)
	}
	if webroot {
		if _, err := exec.LookPath("nginx"); err != nil {
			return fmt.Errorf("install nginx before enabling reverse proxy: %w", err)
		}
		if err := applyDeploymentNginx(options, panelPort, subPort, paths); err != nil {
			return err
		}
		nginxChanged = true
	}
	seen := map[string]bool{}
	for _, domain := range []string{options.PanelDomain, options.SubscriptionDomain, options.InboundDomain} {
		if seen[domain] {
			continue
		}
		seen[domain] = true
		if _, _, err := issueDeploymentCertificate(ctx, domain, webroot, options.Email); err != nil {
			return err
		}
	}
	if options.Nginx {
		if err := applyDeploymentNginx(options, panelPort, subPort, paths); err != nil {
			return err
		}
	}
	values := map[string]string{"webDomain": options.PanelDomain, "subDomain": options.SubscriptionDomain, "inboundDomain": options.InboundDomain, "nginxEnabled": fmt.Sprint(options.Nginx), "acmeEmail": options.Email, "subEnable": "true", "subJsonEnable": "true"}
	if options.Nginx {
		values["webListen"] = "127.0.0.1"
		values["subListen"] = "127.0.0.1"
		values["trustedProxyCIDRs"] = "127.0.0.1/32,::1/128"
		values["webCertFile"] = ""
		values["webKeyFile"] = ""
		values["subCertFile"] = ""
		values["subKeyFile"] = ""
		values["subURI"] = "https://" + options.SubscriptionDomain + paths[0]
		values["subJsonURI"] = "https://" + options.SubscriptionDomain + paths[1]
		values["subClashURI"] = "https://" + options.SubscriptionDomain + paths[2]
	} else {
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
	if webroot {
		if err := os.MkdirAll("/var/lib/x-ui/acme", 0o755); err != nil {
			return "", "", err
		}
		args = append(args, "--webroot", "--webroot-path", "/var/lib/x-ui/acme")
	} else {
		args = append(args, "--standalone")
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()
	command := exec.CommandContext(ctx, "certbot", args...)
	output, err := command.CombinedOutput()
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

func renderDeploymentNginx(options DeploymentOptions, panelPort, subPort int, paths []string) string {
	var result strings.Builder
	seen := map[string]bool{}
	for _, domain := range []string{options.PanelDomain, options.SubscriptionDomain, options.InboundDomain} {
		if seen[domain] {
			continue
		}
		seen[domain] = true
		fmt.Fprintf(&result, "server {\n listen 80;\n server_name %s;\n location ^~ /.well-known/acme-challenge/ { root /var/lib/x-ui/acme; }\n", domain)
		if !options.Nginx || (domain != options.PanelDomain && domain != options.SubscriptionDomain) {
			result.WriteString(" location / { return 404; }\n}\n")
			continue
		}
		cert, key := deploymentCertificatePaths(domain)
		_, certErr := os.Stat(cert)
		_, keyErr := os.Stat(key)
		if certErr != nil || keyErr != nil {
			result.WriteString(" location / { return 503; }\n}\n")
			continue
		}
		result.WriteString(" location / { return 301 https://$host$request_uri; }\n}\nserver {\n listen 443 ssl;\n")
		fmt.Fprintf(&result, " server_name %s;\n ssl_certificate %s;\n ssl_certificate_key %s;\n ssl_protocols TLSv1.2 TLSv1.3;\n", domain, cert, key)
		if domain == options.SubscriptionDomain {
			for _, path := range paths {
				fmt.Fprintf(&result, " location ^~ %s { proxy_pass http://127.0.0.1:%d; proxy_set_header Host $host; proxy_set_header X-Forwarded-Proto $scheme; }\n", path, subPort)
			}
		}
		if domain == options.PanelDomain {
			fmt.Fprintf(&result, " location / { proxy_pass http://127.0.0.1:%d; proxy_http_version 1.1; proxy_set_header Host $host; proxy_set_header X-Forwarded-Proto $scheme; proxy_set_header X-Forwarded-For $remote_addr; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection \"upgrade\"; }\n", panelPort)
		} else {
			result.WriteString(" location / { return 404; }\n")
		}
		result.WriteString("}\n")
	}
	return result.String()
}

func applyDeploymentNginx(options DeploymentOptions, panelPort, subPort int, paths []string) error {
	return applyDeploymentNginxContent([]byte(renderDeploymentNginx(options, panelPort, subPort, paths)))
}

func applyDeploymentNginxContent(content []byte) error {
	path := "/etc/nginx/conf.d/x-ui.conf"
	old, readErr := os.ReadFile(path)
	if readErr != nil && !os.IsNotExist(readErr) {
		return readErr
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	if content == nil {
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			return err
		}
	} else {
		if err := os.WriteFile(path, content, 0o644); err != nil {
			return err
		}
	}
	restore := func() {
		if readErr == nil {
			_ = os.WriteFile(path, old, 0o644)
		} else {
			_ = os.Remove(path)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if output, err := exec.CommandContext(ctx, "nginx", "-t").CombinedOutput(); err != nil {
		restore()
		return fmt.Errorf("nginx rejected configuration: %s (%w)", output, err)
	}
	if output, err := exec.CommandContext(ctx, "systemctl", "reload", "nginx").CombinedOutput(); err != nil {
		restore()
		_ = exec.CommandContext(ctx, "systemctl", "reload", "nginx").Run()
		return fmt.Errorf("nginx reload failed: %s (%w)", output, err)
	}
	return nil
}
