package service

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"sync/atomic"

	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/logger"
)

// A public inbound on TCP 443 with TLS or REALITY keeps its port in the panel and in every link
// while the nginx router holds 443: the core runs it on a loopback port that nginx routes its names to.

// routerFrontedPortBase starts the loopback ports of fronted inbounds, above the router's own range.
const routerFrontedPortBase = nginxRouterPortBase + 10000

// routerDeploying makes a deployment front the :443 inbounds before nginx takes the port.
var routerDeploying atomic.Bool

// udpOnlyProtocols never listen on TCP, so they share 443 with nginx.
var udpOnlyProtocols = map[model.Protocol]bool{
	model.Hysteria: true, model.WireGuard: true, model.AmneziaWG: true, model.TUIC: true,
}

func init() {
	model.RouterPort = routerPort
}

// usesTCP reports whether an inbound listens on TCP, the side of 443 nginx takes.
func usesTCP(inbound *model.Inbound) bool {
	if udpOnlyProtocols[inbound.Protocol] {
		return false
	}
	var stream struct {
		Network string `json:"network"`
	}
	_ = json.Unmarshal([]byte(inbound.StreamSettings), &stream)
	return stream.Network != "kcp"
}

// routerFrontable is a public TCP :443 inbound of this box with TLS names nginx can route by.
func routerFrontable(inbound *model.Inbound) bool {
	if inbound.Port != 443 || (inbound.NodeID != nil && *inbound.NodeID != 0) || !usesTCP(inbound) {
		return false
	}
	switch strings.Trim(inbound.Listen, "[]") {
	case "", "0.0.0.0", "::":
	default:
		return false
	}
	switch inbound.Protocol {
	case model.VLESS, model.VMESS, model.Trojan, model.Shadowsocks:
	default:
		return false
	}
	return len(routerFrontedNames(inbound)) > 0
}

func routerFrontedNames(inbound *model.Inbound) []string {
	var stream routerStream
	if json.Unmarshal([]byte(inbound.StreamSettings), &stream) != nil {
		return nil
	}
	return routerStreamNames(stream)
}

// routerActive is true while this box's nginx router serves 443 or is being deployed.
func routerActive() bool {
	if routerDeploying.Load() {
		return true
	}
	settings := &SettingService{}
	enabled, err := settings.getBool("nginxEnabled")
	if err != nil || !enabled {
		return false
	}
	frontPort, err := settings.getInt("nginxFrontPort")
	return err == nil && frontPort != 0
}

// routerPort is the loopback port a frontable inbound runs on while the router is active.
func routerPort(inbound *model.Inbound) (int, bool) {
	if !routerFrontable(inbound) || !routerActive() {
		return 0, false
	}
	port, err := routerFrontedPort(inbound.Id)
	return port, err == nil
}

// routerFrontedPort derives a stable loopback port from the inbound id, stepping past ports that
// inbounds, the panel or the subscription server use.
func routerFrontedPort(id int) (int, error) {
	var ports []int
	if err := database.GetDB().Model(&model.Inbound{}).Where("(node_id IS NULL OR node_id = 0) AND id <> ?", id).Pluck("port", &ports).Error; err != nil {
		return 0, err
	}
	settings := &SettingService{}
	if port, err := settings.GetPort(); err == nil {
		ports = append(ports, port)
	}
	if port, err := settings.GetSubPort(); err == nil {
		ports = append(ports, port)
	}
	for offset := range 10000 {
		port := routerFrontedPortBase + (id+offset)%10000
		if !slices.Contains(ports, port) {
			return port, nil
		}
	}
	return 0, fmt.Errorf("no loopback port left for inbound %d behind the nginx router", id)
}

// routerPortConflicts names the enabled inbounds of this box that hold TCP 80 or 443 and that the
// router cannot front: no TLS names to route by, or a port nginx keeps for itself.
func routerPortConflicts() ([]string, error) {
	var inbounds []*model.Inbound
	if err := database.GetDB().Where("enable = ? AND (node_id IS NULL OR node_id = 0) AND port IN ?", true, []int{80, 443}).Find(&inbounds).Error; err != nil {
		return nil, err
	}
	var conflicts []string
	for _, inbound := range inbounds {
		if !usesTCP(inbound) || routerFrontable(inbound) {
			continue
		}
		name := inbound.Remark
		if name == "" {
			name = inbound.Tag
		}
		conflicts = append(conflicts, fmt.Sprintf("%q (%s, TCP %d)", name, inbound.Protocol, inbound.Port))
	}
	return conflicts, nil
}

// routerFrontsInbounds reports whether any enabled inbound of this box moves behind the router.
func routerFrontsInbounds() bool {
	var inbounds []*model.Inbound
	if err := database.GetDB().Where("enable = ? AND (node_id IS NULL OR node_id = 0) AND port = ?", true, 443).Find(&inbounds).Error; err != nil {
		return false
	}
	return slices.ContainsFunc(inbounds, routerFrontable)
}

// restartFrontedInbounds reloads the core this process runs so fronted inbounds take or leave
// their loopback ports; the CLI runs none, and its caller stops the service around a deployment.
func restartFrontedInbounds() {
	if process := currentXrayProcess(); process == nil || !process.IsRunning() {
		return
	}
	if err := (&XrayService{}).RestartXray(true); err != nil {
		logger.Warning("nginx router: reloading the core for inbounds behind it failed:", err)
	}
}
