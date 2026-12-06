package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"regexp"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/logger"
	"github.com/mhsanaei/3x-ui/v3/internal/util/random"
	"github.com/mhsanaei/3x-ui/v3/internal/web/runtime"
)

// A bridge route sends a front's variant to an inbound on another server: the front's box dials
// it as a client, with a service client the panel keeps in the target inbound.
var bridgeProtocols = map[model.Protocol]bool{
	model.VLESS: true, model.VMESS: true, model.Trojan: true, model.Shadowsocks: true,
}

var bridgeClientEmailRe = regexp.MustCompile(`^bridge-(\d+)-(\d+)$`)

func init() {
	runtime.BridgeOutbound = func(front *model.Inbound, targetID int) (string, json.RawMessage, error) {
		outbound, err := renderBridgeOutbound(nil, front, targetID)
		if err != nil {
			return bridgeOutboundTag(targetID), nil, err
		}
		raw, err := json.Marshal(outbound)
		return bridgeOutboundTag(targetID), raw, err
	}
}

func bridgeClientEmail(frontID, targetID int) string {
	return fmt.Sprintf("bridge-%d-%d", frontID, targetID)
}

func bridgeOutboundTag(targetID int) string {
	return fmt.Sprintf("bog-bridge-%d", targetID)
}

func sameBox(a, b *int) bool {
	return (a == nil && b == nil) || (a != nil && b != nil && *a == *b)
}

func bridgeTargetByID(tx *gorm.DB, tag string) (*model.Inbound, error) {
	id, err := strconv.Atoi(tag)
	if err != nil || id <= 0 {
		return nil, fmt.Errorf("bridge target %q is not an inbound id", tag)
	}
	if tx == nil {
		tx = database.GetDB()
	}
	var target model.Inbound
	if err := tx.Where("id = ?", id).First(&target).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, fmt.Errorf("inbound %d does not exist", id)
		}
		return nil, err
	}
	return &target, nil
}

func checkBridgeTarget(tx *gorm.DB, front *model.Inbound, tag string) error {
	target, err := bridgeTargetByID(tx, tag)
	if err != nil {
		return err
	}
	switch {
	case target.Id == front.Id:
		return errors.New("an inbound cannot bridge to itself")
	case sameBox(front.NodeID, target.NodeID):
		return fmt.Errorf("inbound %q runs on the same server; route to it as an inbound instead", target.Tag)
	case !target.Enable:
		return fmt.Errorf("inbound %q is disabled", target.Tag)
	case !bridgeProtocols[target.Protocol]:
		return fmt.Errorf("inbound %q (%s) cannot be bridged to; use VLESS, VMess, Trojan or Shadowsocks", target.Tag, target.Protocol)
	}
	if _, _, err := bridgeEndpoint(target); err != nil {
		return fmt.Errorf("inbound %q: %w", target.Tag, err)
	}
	return nil
}

// bridgeEndpoint is where another box reaches target: its first share endpoint (the router's :443
// for an inbound behind nginx), else the address of the server that runs it with its own port.
func bridgeEndpoint(target *model.Inbound) (string, int, error) {
	var stream struct {
		ExternalProxy []struct {
			Dest string `json:"dest"`
			Port int    `json:"port"`
		} `json:"externalProxy"`
	}
	_ = json.Unmarshal([]byte(target.StreamSettings), &stream)
	for _, proxy := range stream.ExternalProxy {
		if strings.TrimSpace(proxy.Dest) != "" && proxy.Port > 0 {
			return strings.TrimSpace(proxy.Dest), proxy.Port, nil
		}
	}
	if ip := net.ParseIP(target.Listen); ip != nil && ip.IsLoopback() {
		return "", 0, errors.New("it listens only on this machine and has no public address in its links")
	}
	address := ""
	if target.NodeID != nil {
		var nodes []*model.Node
		if err := database.GetDB().Find(&nodes).Error; err != nil {
			return "", 0, err
		}
		address = NewNodeAddressBook(nodes).HostingAddress(target.NodeID, target.OriginNodeGuid)
	} else {
		settings := SettingService{}
		options, _ := settings.GetDeploymentOptions()
		address = firstNonEmptyString(options.InboundDomain, options.PanelDomain)
		if address == "" {
			address, _ = (&ServerService{}).PublicAddresses()
		}
	}
	if address == "" {
		return "", 0, errors.New("the address of its server is unknown")
	}
	return address, target.Port, nil
}

// bridgeClientOf finds the service client of front in target's settings.
func bridgeClientOf(target *model.Inbound, frontID int) (map[string]any, error) {
	var settings struct {
		Clients []map[string]any `json:"clients"`
	}
	if err := json.Unmarshal([]byte(target.Settings), &settings); err != nil {
		return nil, err
	}
	email := bridgeClientEmail(frontID, target.Id)
	for _, client := range settings.Clients {
		if client["email"] == email {
			return client, nil
		}
	}
	return nil, fmt.Errorf("service client %s is missing in inbound %q", email, target.Tag)
}

// renderBridgeOutbound builds the client outbound front's box uses to reach target.
func renderBridgeOutbound(tx *gorm.DB, front *model.Inbound, targetID int) (map[string]any, error) {
	target, err := bridgeTargetByID(tx, strconv.Itoa(targetID))
	if err != nil {
		return nil, err
	}
	address, port, err := bridgeEndpoint(target)
	if err != nil {
		return nil, err
	}
	client, err := bridgeClientOf(target, front.Id)
	if err != nil {
		return nil, err
	}
	var settings map[string]any
	_ = json.Unmarshal([]byte(target.Settings), &settings)
	server := map[string]any{"address": address, "port": port}
	switch target.Protocol {
	case model.VLESS:
		server["id"] = client["id"]
		server["encryption"] = firstNonEmptyString(stringOf(settings["encryption"]), "none")
		server["flow"] = stringOf(client["flow"])
	case model.VMESS:
		server["id"] = client["id"]
		server["security"] = "auto"
	case model.Trojan:
		server["password"] = client["password"]
	case model.Shadowsocks:
		method := stringOf(settings["method"])
		server["method"] = method
		server["password"] = stringOf(client["password"])
		if strings.HasPrefix(method, "2022-") {
			server["password"] = stringOf(settings["password"]) + ":" + stringOf(client["password"])
		}
	default:
		return nil, fmt.Errorf("inbound %q cannot be bridged to", target.Tag)
	}
	stream, err := bridgeClientStream(target)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"tag": bridgeOutboundTag(target.Id), "protocol": string(target.Protocol),
		"settings": server, "streamSettings": stream,
	}, nil
}

// bridgeClientStream turns target's stored stream into the dialing side: same transport, TLS by
// the server name, REALITY with the inbound's public key; server-only settings are dropped.
func bridgeClientStream(target *model.Inbound) (map[string]any, error) {
	var full map[string]any
	if err := json.Unmarshal([]byte(target.StreamSettings), &full); err != nil || full == nil {
		full = map[string]any{"network": "tcp", "security": "none"}
	}
	client := map[string]any{}
	for key, value := range full {
		switch key {
		case "tlsSettings", "realitySettings", "sockopt", "externalProxy":
		default:
			client[key] = value
		}
	}
	disableProxyProtocol(client)
	switch full["security"] {
	case "tls":
		tls := childMap(full, "tlsSettings")
		out := map[string]any{"serverName": stringOf(tls["serverName"])}
		if alpn, ok := tls["alpn"]; ok {
			out["alpn"] = alpn
		}
		out["fingerprint"] = firstNonEmptyString(stringOf(childMap(tls, "settings")["fingerprint"]), "chrome")
		client["tlsSettings"] = out
	case "reality":
		reality := childMap(full, "realitySettings")
		hints := childMap(reality, "settings")
		publicKey := firstNonEmptyString(stringOf(hints["publicKey"]), realityPublicKey(reality["privateKey"]))
		names, _ := reality["serverNames"].([]any)
		ids, _ := reality["shortIds"].([]any)
		if publicKey == "" || len(names) == 0 {
			return nil, fmt.Errorf("inbound %q has incomplete REALITY keys", target.Tag)
		}
		shortID := ""
		if len(ids) > 0 {
			shortID = stringOf(ids[0])
		}
		client["realitySettings"] = map[string]any{
			"serverName": names[0], "publicKey": publicKey, "shortId": shortID,
			"fingerprint": firstNonEmptyString(stringOf(hints["fingerprint"]), "chrome"),
			"spiderX":     stringOf(hints["spiderX"]),
		}
	}
	return client, nil
}

// bridgePairs are the (front, target) pairs the current fronts ask for.
func bridgePairs() (map[[2]int]bool, error) {
	var fronts []model.Inbound
	if err := database.GetDB().Where("route_variants <> ?", "").Find(&fronts).Error; err != nil {
		return nil, err
	}
	pairs := map[[2]int]bool{}
	for i := range fronts {
		for _, v := range fronts[i].RouteVariantList() {
			if kind, tag, ok := model.SplitRouteTarget(v.Target); ok && kind == model.RouteTargetBridge {
				if id, err := strconv.Atoi(tag); err == nil {
					pairs[[2]int{fronts[i].Id, id}] = true
				}
			}
		}
	}
	return pairs, nil
}

// ApplyBridges runs after an inbound change on the master: it syncs the service clients, then
// refreshes every front whose bridge outbound may have changed (a new client, or changed targets).
func (s *InboundService) ApplyBridges(changed ...*model.Inbound) {
	// Bridges join two servers, so only a master (a panel with nodes) owns the service clients.
	var nodes int64
	if s.FromNodeSync || database.GetDB().Model(&model.Node{}).Count(&nodes).Error != nil || nodes == 0 {
		return
	}
	added, err := s.SyncBridgeClients()
	if err != nil {
		logger.Warning("bridge: service clients:", err)
	}
	changedIDs := map[int]bool{}
	for _, ib := range changed {
		if ib != nil {
			changedIDs[ib.Id] = true
		}
	}
	pairs, err := bridgePairs()
	if err != nil {
		logger.Warning("bridge: list fronts:", err)
		return
	}
	refresh := map[int]bool{}
	for pair := range pairs {
		if added[pair] || changedIDs[pair[1]] {
			refresh[pair[0]] = true
		}
	}
	reconcileLocal := false
	for frontID := range refresh {
		var front model.Inbound
		if err := database.GetDB().Where("id = ?", frontID).First(&front).Error; err != nil {
			continue
		}
		if front.NodeID == nil {
			reconcileLocal = true
			continue
		}
		rt, push, _, err := s.nodePushPlan(&front)
		if err != nil || !push {
			continue
		}
		if err := rt.UpdateInbound(context.Background(), &front, &front); err != nil {
			logger.Warningf("bridge: refresh front %q on %s: %v", front.Tag, rt.Name(), err)
		}
	}
	if reconcileLocal {
		(&XrayService{}).ReconcileNow()
	}
}

// SyncBridgeClients keeps one service client per bridged (front, target) pair in the target
// inbound and removes those no route uses any more; it returns the pairs it added.
func (s *InboundService) SyncBridgeClients() (map[[2]int]bool, error) {
	pairs, err := bridgePairs()
	if err != nil {
		return nil, err
	}
	var records []model.ClientRecord
	if err := database.GetDB().Where("email LIKE ?", "bridge-%").Find(&records).Error; err != nil {
		return nil, err
	}
	added := map[[2]int]bool{}
	clients := ClientService{}
	var result error
	existing := map[[2]int]bool{}
	for _, rec := range records {
		match := bridgeClientEmailRe.FindStringSubmatch(rec.Email)
		if match == nil {
			continue
		}
		frontID, _ := strconv.Atoi(match[1])
		targetID, _ := strconv.Atoi(match[2])
		pair := [2]int{frontID, targetID}
		if pairs[pair] {
			existing[pair] = true
			continue
		}
		if _, err := clients.DeleteByEmail(s, rec.Email, false); err != nil {
			result = errors.Join(result, fmt.Errorf("remove %s: %w", rec.Email, err))
		}
	}
	for pair := range pairs {
		if existing[pair] {
			continue
		}
		target, err := bridgeTargetByID(nil, strconv.Itoa(pair[1]))
		if err != nil {
			result = errors.Join(result, err)
			continue
		}
		client, err := newBridgeClient(target, pair[0])
		if err != nil {
			result = errors.Join(result, err)
			continue
		}
		if _, err := clients.CreateOne(s, target.Id, client); err != nil {
			result = errors.Join(result, fmt.Errorf("add %s to %q: %w", client.Email, target.Tag, err))
			continue
		}
		added[pair] = true
		logger.Infof("bridge: service client %s added to inbound %q", client.Email, target.Tag)
	}
	return added, result
}

func newBridgeClient(target *model.Inbound, frontID int) (model.Client, error) {
	client := model.Client{Email: bridgeClientEmail(frontID, target.Id), Enable: true}
	switch target.Protocol {
	case model.VLESS, model.VMESS:
		client.ID = uuid.NewString()
	case model.Trojan:
		client.Password = random.Seq(24)
	case model.Shadowsocks:
		var settings map[string]any
		_ = json.Unmarshal([]byte(target.Settings), &settings)
		user, _, err := probeClient(model.Shadowsocks, settings, settings)
		if err != nil {
			return client, err
		}
		client.Password = stringOf(user["password"])
	default:
		return client, fmt.Errorf("inbound %q cannot be bridged to", target.Tag)
	}
	return client, nil
}
