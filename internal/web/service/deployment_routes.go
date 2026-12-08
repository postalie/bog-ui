package service

import (
	"context"
	"encoding/json"
	"net"
	"os"
	"runtime"
	"slices"
	"strconv"
	"strings"

	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/logger"
)

// nginxInboundRoute sends one TLS name arriving on :443 to an inbound behind the router.
type nginxInboundRoute struct {
	name string
	port int
	tag  string
}

// routerStream is the part of an inbound's stream settings that decides whether the router serves it.
type routerStream struct {
	Security string `json:"security"`
	Sockopt  struct {
		AcceptProxyProtocol bool `json:"acceptProxyProtocol"`
	} `json:"sockopt"`
	ExternalProxy []routerExternalProxy `json:"externalProxy"`
	TLSSettings   struct {
		ServerName string `json:"serverName"`
	} `json:"tlsSettings"`
	RealitySettings struct {
		ServerNames []string `json:"serverNames"`
	} `json:"realitySettings"`
}

type routerExternalProxy struct {
	Port int `json:"port"`
}

// routerNames are the TLS names an inbound answers behind the router: it listens on 127.0.0.1,
// takes the router's PROXY header and its links point at :443. nil for any other inbound.
func routerNames(inbound *model.Inbound, frontPort int) []string {
	if inbound.Listen != "127.0.0.1" {
		return nil
	}
	var stream routerStream
	if json.Unmarshal([]byte(inbound.StreamSettings), &stream) != nil || !stream.Sockopt.AcceptProxyProtocol {
		return nil
	}
	if inbound.Port != frontPort && !slices.ContainsFunc(stream.ExternalProxy, func(proxy routerExternalProxy) bool { return proxy.Port == 443 }) {
		return nil
	}
	return routerStreamNames(stream)
}

// routerStreamNames are the TLS names a TLS or REALITY stream answers, as nginx can route them.
func routerStreamNames(stream routerStream) []string {
	var names []string
	switch stream.Security {
	case "tls":
		names = []string{stream.TLSSettings.ServerName}
	case "reality":
		names = stream.RealitySettings.ServerNames
	}
	result := make([]string, 0, len(names))
	for _, name := range names {
		name = strings.ToLower(strings.TrimSpace(name))
		if ValidDeploymentDomain(name) && net.ParseIP(name) == nil && !slices.Contains(result, name) {
			result = append(result, name)
		}
	}
	return result
}

// nginxInboundRoutes lists the names of this server's enabled inbounds behind the router, those
// set up for it and the public :443 ones it fronts; a name two inbounds claim goes to the lower id.
func nginxInboundRoutes(frontPort int) ([]nginxInboundRoute, error) {
	var inbounds []*model.Inbound
	if err := database.GetDB().Where("enable = ? AND (node_id IS NULL OR node_id = 0) AND (listen = ? OR port = ?)", true, "127.0.0.1", 443).Order("id").Find(&inbounds).Error; err != nil {
		return nil, err
	}
	var routes []nginxInboundRoute
	for _, inbound := range inbounds {
		names, port := routerNames(inbound, frontPort), inbound.Port
		if fronted, ok := routerPort(inbound); ok {
			names, port = routerFrontedNames(inbound), fronted
		}
		for _, name := range names {
			if i := slices.IndexFunc(routes, func(route nginxInboundRoute) bool { return route.name == name }); i >= 0 {
				logger.Warningf("nginx router: %s is claimed by inbounds %q and %q; %q keeps it", name, routes[i].tag, inbound.Tag, routes[i].tag)
				continue
			}
			routes = append(routes, nginxInboundRoute{name: name, port: port, tag: inbound.Tag})
		}
	}
	return routes, nil
}

// adoptedSiteNames are the server names of foreign sites moved behind the router onto sitesPort.
func adoptedSiteNames(cfg *nginxConfig, sitesPort int) []string {
	if sitesPort == 0 {
		return nil
	}
	var names []string
	for id, block := range cfg.Blocks {
		if block.Name != "server" || block.inStream() || isManagedNginxFile(block.File) {
			continue
		}
		statements := cfg.blockStatements(id)
		if !slices.ContainsFunc(statements, func(statement nginxStatement) bool {
			return statement.Words[0] == "listen" && len(statement.Words) > 1 && statement.Words[1] == "127.0.0.1:"+strconv.Itoa(sitesPort)
		}) {
			continue
		}
		names = appendServerNames(names, statements)
	}
	return names
}

// appendServerNames adds a block's routable server_name values: exact or wildcard names only.
func appendServerNames(names []string, statements []nginxStatement) []string {
	for _, statement := range statements {
		if statement.Words[0] != "server_name" {
			continue
		}
		for _, name := range statement.Words[1:] {
			name = strings.ToLower(name)
			if name == "" || name == "_" || name == "localhost" || strings.ContainsAny(name, "~$") ||
				net.ParseIP(strings.Trim(name, "[]")) != nil || slices.Contains(names, name) {
				continue
			}
			names = append(names, name)
		}
	}
	return names
}

// NginxRouterRunning reports a deployed router: nginx mode is on, its stream map exists and the
// nginx service is up.
func (s *SettingService) NginxRouterRunning() bool {
	if enabled, err := s.getBool("nginxEnabled"); err != nil || !enabled {
		return false
	}
	if _, err := os.Stat(nginxStreamConfPath); err != nil {
		return false
	}
	return systemNginxMaster() > 0
}

// SyncNginxRouter rewrites the router's SNI map when this server's inbounds behind it changed;
// a job runs it, on the master and on nodes alike, as inbounds come and go.
func (s *SettingService) SyncNginxRouter(ctx context.Context) error {
	if runtime.GOOS != "linux" {
		return nil
	}
	current, err := os.ReadFile(nginxStreamConfPath)
	if err != nil {
		return nil
	}
	options, err := s.GetDeploymentOptions()
	if err != nil || !options.Nginx {
		return err
	}
	if !deploymentLock.TryLock() {
		return nil
	}
	defer deploymentLock.Unlock()
	site := nginxSite{options: options, ipv6: hostHasIPv6()}
	for key, port := range map[string]*int{"nginxTlsPort": &site.tlsPort, "nginxFrontPort": &site.frontPort, "nginxSitesPort": &site.sitesPort} {
		if *port, err = s.getInt(key); err != nil {
			return err
		}
	}
	if site.frontPort == 0 {
		return nil
	}
	if site.inboundRoutes, err = nginxInboundRoutes(site.frontPort); err != nil {
		return err
	}
	if cfg, err := loadNginxConfig(nginxMainConfPath); err == nil {
		site.siteNames = adoptedSiteNames(cfg, site.sitesPort)
	}
	rendered := site.renderStream()
	if rendered == string(current) {
		return nil
	}
	logger.Info("nginx router: inbound names changed, updating the SNI map")
	return applyNginxFiles(ctx, map[string][]byte{nginxStreamConfPath: []byte(rendered)})
}
