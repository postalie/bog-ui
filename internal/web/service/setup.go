package service

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"slices"
	"strconv"
	"strings"

	"github.com/google/uuid"

	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
)

const (
	setupTokenHashKey = "setupTokenHash"
	setupCompletedKey = "setupCompleted"
	setupFrontPort    = 443
)

// ErrSetupCompleted is returned once the wizard has run; the installer's token is gone by then.
var ErrSetupCompleted = errors.New("setup already completed")

var errSetupToken = errors.New("invalid setup token")

// SetupState is what the first-run wizard shows before each step.
type SetupState struct {
	PanelDomain    string   `json:"panelDomain" example:"panel.example.com"`
	SubDomain      string   `json:"subDomain" example:"sub.example.com"`
	NginxEnabled   bool     `json:"nginxEnabled" example:"true"`
	NginxFrontPort int      `json:"nginxFrontPort" example:"28682"`
	PublicIPv4     string   `json:"publicIPv4" example:"203.0.113.10"`
	PublicIPv6     string   `json:"publicIPv6" example:"2001:db8::10"`
	Username       string   `json:"username" example:"admin"`
	RealityTargets []string `json:"realityTargets" example:"[\"www.microsoft.com:443\"]"`
	Outbounds      []string `json:"outbounds" example:"[\"direct\",\"blocked\"]"`
	Balancers      []string `json:"balancers" example:"[]"`
	FrontInboundId int      `json:"frontInboundId" example:"0"`
}

// SetupFrontRequest describes the first 443 front: a VLESS REALITY inbound, optionally with a
// first client and route variants.
type SetupFrontRequest struct {
	Target      string               `json:"target" example:"www.microsoft.com:443"`
	ServerName  string               `json:"serverName" example:"www.microsoft.com"`
	Address     string               `json:"address" example:"panel.example.com"`
	ClientEmail string               `json:"clientEmail" example:"me"`
	Routes      []model.RouteVariant `json:"routes"`
}

// SetupFrontResult is the created front and, when a client was added, its subscription URL.
type SetupFrontResult struct {
	InboundId       int    `json:"inboundId" example:"1"`
	Tag             string `json:"tag" example:"in-28682-tcp"`
	SubscriptionURL string `json:"subscriptionUrl" example:"https://sub.example.com/sub/a1b2c3d4e5f6a7b8"`
}

// SetupService runs the first-run wizard: the installer prints a one-time token that stands in
// for a login until the wizard finishes.
type SetupService struct {
	settings SettingService
}

func hashSetupToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// NewSetupToken starts (or restarts) the wizard and returns the token; only its hash is stored.
func (s *SetupService) NewSetupToken() (string, error) {
	var b [32]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	token := base64.RawURLEncoding.EncodeToString(b[:])
	if err := s.settings.setString(setupTokenHashKey, hashSetupToken(token)); err != nil {
		return "", err
	}
	if err := s.settings.setBool(setupCompletedKey, false); err != nil {
		return "", err
	}
	return token, nil
}

// Pending reports whether a wizard is waiting for its token.
func (s *SetupService) Pending() bool {
	done, err := s.settings.getBool(setupCompletedKey)
	if err != nil || done {
		return false
	}
	hash, err := s.settings.getString(setupTokenHashKey)
	return err == nil && hash != ""
}

// CheckToken accepts only the current wizard's token.
func (s *SetupService) CheckToken(token string) error {
	if !s.Pending() {
		return ErrSetupCompleted
	}
	hash, err := s.settings.getString(setupTokenHashKey)
	if err != nil {
		return err
	}
	got := hashSetupToken(strings.TrimSpace(token))
	if token == "" || subtle.ConstantTimeCompare([]byte(got), []byte(hash)) != 1 {
		return errSetupToken
	}
	return nil
}

// State gathers what the wizard's steps need; ipv4/ipv6 are this server's public addresses.
func (s *SetupService) State(ipv4, ipv6, username string) (*SetupState, error) {
	options, err := s.settings.GetDeploymentOptions()
	if err != nil {
		return nil, err
	}
	frontPort, err := s.settings.GetNginxFrontPort()
	if err != nil {
		return nil, err
	}
	if ipv4 == "N/A" {
		ipv4 = ""
	}
	if ipv6 == "N/A" {
		ipv6 = ""
	}
	state := &SetupState{
		PanelDomain: options.PanelDomain, SubDomain: options.SubscriptionDomain,
		NginxEnabled: options.Nginx, NginxFrontPort: frontPort,
		PublicIPv4: ipv4, PublicIPv6: ipv6, Username: username,
		RealityTargets: []string{}, Outbounds: []string{}, Balancers: []string{},
	}
	if csv, err := s.settings.GetRealityScanCandidates(); err == nil {
		for _, target := range strings.Split(csv, ",") {
			if target = strings.TrimSpace(target); target != "" && !strings.Contains(target, "/") {
				state.RealityTargets = append(state.RealityTargets, target)
			}
		}
	}
	outbounds, balancers, err := localRoutingTargets()
	if err != nil {
		return nil, err
	}
	for tag := range outbounds {
		if tag != "" {
			state.Outbounds = append(state.Outbounds, tag)
		}
	}
	for tag := range balancers {
		if tag != "" {
			state.Balancers = append(state.Balancers, tag)
		}
	}
	slices.Sort(state.Outbounds)
	slices.Sort(state.Balancers)
	if front, err := setupFrontInbound(frontPort); err != nil {
		return nil, err
	} else if front != nil {
		state.FrontInboundId = front.Id
	}
	return state, nil
}

// StartSubDomain points subscriptions at domain (empty: the panel's own domain) through the
// deployment job the Domains page uses.
func (s *SetupService) StartSubDomain(domain string) (DeploymentJob, error) {
	options, err := s.settings.GetDeploymentOptions()
	if err != nil {
		return DeploymentJob{}, err
	}
	if options.PanelDomain == "" {
		return DeploymentJob{}, errors.New("the panel has no domain yet: set one under Settings → Domains")
	}
	options.SubscriptionDomain = strings.ToLower(strings.TrimSpace(domain))
	if options.SubscriptionDomain == "" {
		options.SubscriptionDomain = options.PanelDomain
	}
	if options.InboundDomain == "" {
		options.InboundDomain = options.PanelDomain
	}
	if err := options.Validate(); err != nil {
		return DeploymentJob{}, err
	}
	return StartDeploymentJob(func(ctx context.Context) (string, string, error) {
		return "", "", s.settings.ConfigureDeployment(ctx, options)
	})
}

// setupFrontInbound finds the inbound already serving the 443 front, if any.
func setupFrontInbound(frontPort int) (*model.Inbound, error) {
	query := database.GetDB().Model(&model.Inbound{}).Where("node_id IS NULL AND protocol = ?", model.VLESS)
	if frontPort > 0 {
		query = query.Where("port = ? AND listen = ?", frontPort, "127.0.0.1")
	} else {
		query = query.Where("port = ?", setupFrontPort)
	}
	var inbounds []model.Inbound
	if err := query.Order("id").Limit(1).Find(&inbounds).Error; err != nil {
		return nil, err
	}
	if len(inbounds) == 0 {
		return nil, nil
	}
	return &inbounds[0], nil
}

func randomHex(bytes int) (string, error) {
	b := make([]byte, bytes)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

// realityShortIds returns ids of 16, 8 and 4 hex digits, the lengths clients commonly accept.
func realityShortIds() ([]string, error) {
	ids := make([]string, 0, 3)
	for _, n := range []int{8, 4, 2} {
		id, err := randomHex(n)
		if err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, nil
}

func validRealityTarget(target string) bool {
	host, port, err := net.SplitHostPort(target)
	if err != nil || host == "" {
		return false
	}
	n, err := strconv.Atoi(port)
	return err == nil && n > 0 && n <= 65535
}

// BuildFront assembles the first 443 front for userId. Behind the nginx router it listens on
// 127.0.0.1:<nginxFrontPort> and takes the PROXY header; without nginx it takes public 443.
func (s *SetupService) BuildFront(req SetupFrontRequest, userId int, keys map[string]any) (*model.Inbound, string, error) {
	frontPort, err := s.settings.GetNginxFrontPort()
	if err != nil {
		return nil, "", err
	}
	if existing, err := setupFrontInbound(frontPort); err != nil {
		return nil, "", err
	} else if existing != nil {
		return nil, "", fmt.Errorf("the 443 front already exists (inbound %q)", existing.Tag)
	}
	req.Target = strings.TrimSpace(req.Target)
	req.ServerName = strings.ToLower(strings.TrimSpace(req.ServerName))
	req.Address = strings.TrimSpace(req.Address)
	req.ClientEmail = strings.TrimSpace(req.ClientEmail)
	if !validRealityTarget(req.Target) {
		return nil, "", errors.New("REALITY target must be host:port, e.g. www.microsoft.com:443")
	}
	if req.ServerName == "" {
		req.ServerName, _, _ = net.SplitHostPort(req.Target)
	}
	privateKey, _ := keys["privateKey"].(string)
	publicKey, _ := keys["publicKey"].(string)
	if privateKey == "" || publicKey == "" {
		return nil, "", errors.New("could not generate REALITY keys")
	}
	shortIds, err := realityShortIds()
	if err != nil {
		return nil, "", err
	}

	stream := map[string]any{
		"network":     "tcp",
		"security":    "reality",
		"tcpSettings": map[string]any{"acceptProxyProtocol": false, "header": map[string]any{"type": "none"}},
		"realitySettings": map[string]any{
			"show": false, "xver": 0, "target": req.Target, "serverNames": []string{req.ServerName},
			"privateKey": privateKey, "minClientVer": "", "maxClientVer": "", "maxTimediff": 0,
			"shortIds": shortIds, "mldsa65Seed": "",
			"settings": map[string]any{
				"publicKey": publicKey, "fingerprint": "chrome", "serverName": "",
				"spiderX": "/", "mldsa65Verify": "",
			},
		},
	}
	inbound := &model.Inbound{
		UserId: userId, Remark: "443 front", Enable: true, Protocol: model.VLESS,
		Port: setupFrontPort,
	}
	if frontPort > 0 {
		inbound.Listen, inbound.Port = "127.0.0.1", frontPort
		stream["sockopt"] = map[string]any{"acceptProxyProtocol": true}
		if req.Address == "" {
			return nil, "", errors.New("enter the address clients connect to (the panel domain or this server's IP)")
		}
	}
	if req.Address != "" {
		stream["externalProxy"] = []map[string]any{{"forceTls": "same", "dest": req.Address, "port": setupFrontPort, "remark": ""}}
	}

	clients := []map[string]any{}
	subId := ""
	if req.ClientEmail != "" {
		if subId, err = randomHex(8); err != nil {
			return nil, "", err
		}
		clients = append(clients, map[string]any{
			"id": uuid.NewString(), "email": req.ClientEmail, "flow": "xtls-rprx-vision",
			"enable": true, "limitIp": 0, "totalGB": 0, "expiryTime": 0, "subId": subId,
			"comment": "", "reset": 0,
		})
	}
	settings := map[string]any{"clients": clients, "decryption": "none", "fallbacks": []any{}}
	sniffing := map[string]any{"enabled": true, "destOverride": []string{"http", "tls", "quic"}, "metadataOnly": false, "routeOnly": false}
	for i, raw := range []struct {
		dst *string
		v   any
	}{{&inbound.Settings, settings}, {&inbound.StreamSettings, stream}, {&inbound.Sniffing, sniffing}} {
		body, err := json.Marshal(raw.v)
		if err != nil {
			return nil, "", fmt.Errorf("front config %d: %w", i, err)
		}
		*raw.dst = string(body)
	}
	if len(req.Routes) > 0 {
		body, err := json.Marshal(req.Routes)
		if err != nil {
			return nil, "", err
		}
		inbound.RouteVariants = string(body)
	}
	return inbound, subId, nil
}

// SubscriptionURL is the client's subscription link once subscriptions have a public URI.
func (s *SetupService) SubscriptionURL(subId string) string {
	if subId == "" {
		return ""
	}
	uri, err := s.settings.getString("subURI")
	if err != nil || uri == "" {
		return ""
	}
	if !strings.HasSuffix(uri, "/") {
		uri += "/"
	}
	return uri + subId
}

// Finish ends the wizard for good: the token no longer opens anything.
func (s *SetupService) Finish() error {
	if err := s.settings.setBool(setupCompletedKey, true); err != nil {
		return err
	}
	return s.settings.setString(setupTokenHashKey, "")
}
