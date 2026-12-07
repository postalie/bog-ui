package service

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os/exec"
	"slices"
	"strings"

	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/tlspin"
)

func checkPinningNginxUnchanged(before map[string][]byte) error {
	for path, contents := range before {
		current, err := readNginxFiles([]string{path})
		if err != nil {
			return err
		}
		if !bytes.Equal(current[path], contents) {
			return errors.New("nginx configuration changed during TLS preparation; reload the wizard before retrying")
		}
	}
	return nil
}

func pinningNameMatches(pattern, name string) bool {
	pattern, name = strings.ToLower(pattern), strings.ToLower(name)
	if pattern == name {
		return true
	}
	if strings.HasPrefix(pattern, "*.") {
		return strings.HasSuffix(name, pattern[1:])
	}
	if strings.HasPrefix(pattern, ".") {
		return name == pattern[1:] || strings.HasSuffix(name, pattern)
	}
	if strings.HasSuffix(pattern, ".*") {
		return strings.HasPrefix(name, pattern[:len(pattern)-1])
	}
	return false
}

func preparePinningNginx(ctx context.Context, ib *model.Inbound, request tlspin.PinningRequest) (map[string][]byte, map[string][]byte, error) {
	if request.Mode != "nginx" {
		return nil, nil, nil
	}
	if request.Port != 443 {
		return nil, nil, errors.New("the managed nginx TLS router uses external port 443")
	}
	settings := &SettingService{}
	if !settings.NginxRouterRunning() {
		return nil, nil, errors.New("the selected server has no running managed nginx TLS router")
	}
	options, err := settings.GetDeploymentOptions()
	if err != nil {
		return nil, nil, err
	}
	site := nginxSite{options: options, ipv6: hostHasIPv6()}
	for key, target := range map[string]*int{"nginxTlsPort": &site.tlsPort, "nginxFrontPort": &site.frontPort, "nginxSitesPort": &site.sitesPort} {
		if *target, err = settings.getInt(key); err != nil {
			return nil, nil, err
		}
	}
	cfg, err := loadNginxConfig(nginxMainConfPath)
	if err != nil {
		return nil, nil, err
	}
	site.siteNames = adoptedSiteNames(cfg, site.sitesPort)
	for _, name := range append(site.tlsDomains(), site.siteNames...) {
		if strings.ContainsAny(name, "~$") || pinningNameMatches(name, request.SNI) {
			return nil, nil, fmt.Errorf("SNI %s conflicts with nginx panel/subscription/site route %s", request.SNI, name)
		}
	}
	if site.inboundRoutes, err = nginxInboundRoutes(site.frontPort); err != nil {
		return nil, nil, err
	}
	if pinningNameMatches(options.InboundDomain, request.SNI) && ib.Port != site.frontPort {
		return nil, nil, errors.New("the requested SNI belongs to the nginx front inbound")
	}
	var localInbounds []model.Inbound
	if err := database.GetDB().Where("enable = ? AND (node_id IS NULL OR node_id = 0)", true).Find(&localInbounds).Error; err != nil {
		return nil, nil, err
	}
	for _, other := range localInbounds {
		if other.Id == ib.Id {
			continue
		}
		for _, name := range routerNames(&other, site.frontPort) {
			if pinningNameMatches(name, request.SNI) {
				return nil, nil, fmt.Errorf("SNI %s is also claimed by inbound %s", request.SNI, other.Tag)
			}
		}
	}
	for _, route := range site.inboundRoutes {
		if route.tag != ib.Tag && pinningNameMatches(route.name, request.SNI) {
			return nil, nil, fmt.Errorf("SNI %s belongs to inbound %s", request.SNI, route.tag)
		}
	}
	previous, err := readNginxFiles([]string{nginxStreamConfPath})
	if err != nil {
		return nil, nil, err
	}
	if string(previous[nginxStreamConfPath]) != site.renderStream() {
		return nil, nil, errors.New("nginx router differs from the panel's managed configuration; reconcile custom/wildcard/default routes before applying TLS pinning")
	}
	site.inboundRoutes = slices.DeleteFunc(site.inboundRoutes, func(route nginxInboundRoute) bool { return route.tag == ib.Tag })
	site.inboundRoutes = append(site.inboundRoutes, nginxInboundRoute{name: strings.ToLower(request.SNI), port: ib.Port, tag: ib.Tag})
	after := map[string][]byte{nginxStreamConfPath: []byte(site.renderStream())}
	if err := writeNginxFiles(after); err != nil {
		return nil, nil, errors.Join(err, writeNginxFiles(previous))
	}
	output, testErr := exec.CommandContext(ctx, "nginx", "-t").CombinedOutput()
	restoreErr := writeNginxFiles(previous)
	if testErr != nil {
		return nil, nil, errors.Join(fmt.Errorf("staged nginx configuration rejected: %s (%w)", output, testErr), restoreErr)
	}
	if restoreErr != nil {
		return nil, nil, restoreErr
	}
	return previous, after, nil
}
