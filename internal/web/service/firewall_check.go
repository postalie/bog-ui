package service

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/logger"
)

// ufwRule is one inbound rule of `ufw status verbose`. A restricted one only matches some
// sources or one interface, so it never decides what an arbitrary client gets.
type ufwRule struct {
	ranges     [][2]int
	proto      string // "" matches tcp and udp
	allow      bool
	restricted bool
	allPorts   bool
}

type ufwState struct {
	active         bool
	defaultAllowIn bool
	rules          []ufwRule
}

// ufwCache keeps one reading for a few seconds: a full config check asks once per inbound.
var ufwCache struct {
	sync.Mutex
	state ufwState
	at    time.Time
}

func currentUfwState() ufwState {
	ufwCache.Lock()
	defer ufwCache.Unlock()
	if time.Since(ufwCache.at) < 5*time.Second {
		return ufwCache.state
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "ufw", "status", "verbose").Output()
	state := ufwState{}
	if err == nil {
		state = parseUfwStatus(string(out))
	}
	ufwCache.state, ufwCache.at = state, time.Now()
	return state
}

func parseUfwStatus(out string) ufwState {
	state := ufwState{}
	inRules := false
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		switch {
		case strings.HasPrefix(line, "Status:"):
			state.active = strings.Contains(line, "active") && !strings.Contains(line, "inactive")
		case strings.HasPrefix(line, "Default:"):
			state.defaultAllowIn = strings.Contains(line, "allow (incoming)")
		case strings.HasPrefix(line, "--"):
			inRules = true
		case inRules && line != "":
			if rule, ok := parseUfwRule(line); ok {
				state.rules = append(state.rules, rule)
			}
		}
	}
	return state
}

// parseUfwRule reads "To  Action  From" columns, such as "80,443/tcp (Nginx Full) ALLOW IN
// Anywhere" or "2053/tcp on wg0 ALLOW IN 203.0.113.5"; outgoing rules and v6 duplicates are left out.
func parseUfwRule(line string) (ufwRule, bool) {
	if i := strings.Index(line, "#"); i >= 0 {
		line = line[:i]
	}
	var cols []string
	for _, col := range strings.Split(line, "  ") {
		if col = strings.TrimSpace(col); col != "" {
			cols = append(cols, col)
		}
	}
	if len(cols) < 3 || strings.Contains(cols[0], "(v6)") || strings.Contains(cols[2], "(v6)") {
		return ufwRule{}, false
	}
	action := strings.Fields(cols[1])
	if len(action) == 0 || (len(action) > 1 && action[1] != "IN") {
		return ufwRule{}, false
	}
	rule := ufwRule{
		allow:      action[0] == "ALLOW" || action[0] == "LIMIT",
		restricted: cols[2] != "Anywhere",
	}
	to := stripUfwAppName(cols[0])
	if iface := strings.Index(to, " on "); iface >= 0 {
		to, rule.restricted = to[:iface], true
	}
	if to == "Anywhere" {
		rule.ranges, rule.allPorts = [][2]int{{1, 65535}}, true
		return rule, true
	}
	if strings.Contains(to, " ") {
		return ufwRule{}, false
	}
	ports, proto, _ := strings.Cut(to, "/")
	rule.proto = proto
	for _, part := range strings.Split(ports, ",") {
		low, high, isRange := strings.Cut(part, ":")
		from, err := strconv.Atoi(low)
		if err != nil {
			return ufwRule{}, false
		}
		to := from
		if isRange {
			if to, err = strconv.Atoi(high); err != nil {
				return ufwRule{}, false
			}
		}
		rule.ranges = append(rule.ranges, [2]int{from, to})
	}
	return rule, true
}

// stripUfwAppName drops the "(Nginx Full)" ufw prints after an app rule's ports but keeps
// what follows it, such as "on wg0".
func stripUfwAppName(to string) string {
	start := strings.Index(to, " (")
	if start < 0 {
		return to
	}
	depth := 0
	for i := start + 1; i < len(to); i++ {
		switch to[i] {
		case '(':
			depth++
		case ')':
			if depth--; depth == 0 {
				return to[:start] + to[i+1:]
			}
		}
	}
	return to[:start]
}

func (r ufwRule) covers(port int, proto string) bool {
	if r.proto != "" && r.proto != proto {
		return false
	}
	for _, span := range r.ranges {
		if port >= span[0] && port <= span[1] {
			return true
		}
	}
	return false
}

// allows applies ufw's own order: the first rule for every source decides, then the default
// policy. A port opened earlier to some sources only is the operator's choice, not a fault.
func (s ufwState) allows(port int, proto string) bool {
	if !s.active {
		return true
	}
	for _, rule := range s.rules {
		if !rule.covers(port, proto) {
			continue
		}
		if !rule.restricted {
			return rule.allow
		}
		// "allow from <admin ip>" opens every port to one host; it says nothing about this one.
		if rule.allow && !rule.allPorts {
			return true
		}
	}
	return s.defaultAllowIn
}

// firewallProblems flags an inbound whose port the host firewall closes to clients: the core
// runs it, but nothing from outside ever reaches it.
func firewallProblems(tag string, port int, transports transportBits, listen string) []ConfigProblem {
	if port <= 0 || listenIsLocal(listen) {
		return nil
	}
	rule, proto, closed := currentUfwState().closedRule(port, transports)
	if !closed {
		return nil
	}
	return []ConfigProblem{{
		Source:  "firewall",
		Code:    "port_firewalled",
		Params:  map[string]string{"tag": tag, "port": strconv.Itoa(port), "proto": proto, "rule": rule},
		Message: "inbound \"" + tag + "\": port " + rule + " is closed by the ufw firewall",
	}}
}

// closedRule names the ufw rule that would open what is closed of port: "443" when both tcp
// and udp are, "443/udp" when only one is.
func (s ufwState) closedRule(port int, transports transportBits) (rule, proto string, closed bool) {
	var protos []string
	for _, transport := range []struct {
		bit   transportBits
		proto string
	}{{transportTCP, "tcp"}, {transportUDP, "udp"}} {
		if transports&transport.bit != 0 && !s.allows(port, transport.proto) {
			protos = append(protos, transport.proto)
		}
	}
	if len(protos) == 0 {
		return "", "", false
	}
	rule = strconv.Itoa(port)
	if len(protos) == 1 {
		proto = protos[0]
		rule += "/" + proto
	}
	return rule, proto, true
}

// FirewallClosedPort is a port this panel serves (subscriptions or a local inbound) that ufw
// keeps closed, so nothing from outside reaches it.
type FirewallClosedPort struct {
	// Kind is sub or inbound; Name is the inbound's remark (or tag).
	Kind  string `json:"kind" example:"sub"`
	Name  string `json:"name,omitempty" example:"VLESS-443"`
	Port  int    `json:"port" example:"2096"`
	Proto string `json:"proto,omitempty" example:"tcp"`
	Rule  string `json:"rule" example:"2096/tcp"`
}

const firewallStatusTTL = time.Minute

// firewallStatus keeps the closed-port list between status ticks: ufw is a Python script,
// too slow to run on every tick, so a stale list is refreshed in the background.
var firewallStatus struct {
	sync.Mutex
	ports      []FirewallClosedPort
	at         time.Time
	refreshing bool
	generation int
}

// FirewallClosedPorts returns the last reading at once and starts a new one when it is stale.
func FirewallClosedPorts() []FirewallClosedPort {
	firewallStatus.Lock()
	defer firewallStatus.Unlock()
	if time.Since(firewallStatus.at) >= firewallStatusTTL && !firewallStatus.refreshing {
		firewallStatus.refreshing = true
		started := firewallStatus.generation
		go func() {
			ports := collectFirewallClosedPorts()
			firewallStatus.Lock()
			defer firewallStatus.Unlock()
			firewallStatus.refreshing = false
			// A port opened meanwhile already stored a newer list; this one predates it.
			if firewallStatus.generation == started {
				firewallStatus.ports, firewallStatus.at = ports, time.Now()
			}
		}()
	}
	return slices.Clone(firewallStatus.ports)
}

func refreshFirewallStatus() {
	ports := collectFirewallClosedPorts()
	firewallStatus.Lock()
	firewallStatus.ports, firewallStatus.at = ports, time.Now()
	firewallStatus.generation++
	firewallStatus.Unlock()
}

func collectFirewallClosedPorts() []FirewallClosedPort {
	state := currentUfwState()
	if !state.active {
		return nil
	}
	var closed []FirewallClosedPort
	seen := make(map[string]bool)
	add := func(kind, name string, port int, transports transportBits, listen string) {
		if port <= 0 || listenIsLocal(listen) {
			return
		}
		rule, proto, isClosed := state.closedRule(port, transports)
		if !isClosed || seen[kind+"|"+rule] {
			return
		}
		seen[kind+"|"+rule] = true
		closed = append(closed, FirewallClosedPort{Kind: kind, Name: name, Port: port, Proto: proto, Rule: rule})
	}

	// The panel's own port is left out: whoever reads Pulse reaches it, so a closed one sits
	// behind a proxy or tunnel on purpose, and opening it would expose the admin panel.
	listeners, err := livePanelListeners()
	if err != nil {
		logger.Warning("firewall status: read panel listeners failed:", err)
	}
	for _, listener := range listeners {
		if listener.name == subListenerName && !subBehindProxy(listener.port) {
			add("sub", "", listener.port, transportTCP, listener.bind.listen)
		}
	}

	var inbounds []model.Inbound
	if err := database.GetDB().
		Select("remark", "tag", "listen", "port", "protocol", "settings", "stream_settings").
		Where("enable = ? AND node_id IS NULL", true).
		Order("port").
		Find(&inbounds).Error; err != nil {
		logger.Warning("firewall status: list inbounds failed:", err)
		return closed
	}
	for _, ib := range inbounds {
		// A tun inbound is a local interface; its port field opens no socket.
		if ib.Protocol == "tun" {
			continue
		}
		name := ib.Remark
		if name == "" {
			name = ib.Tag
		}
		add("inbound", name, ib.Port, inboundTransports(ib.Protocol, ib.StreamSettings, ib.Settings), ib.Listen)
	}
	return closed
}

// subBehindProxy reports a subscription URI set to another port than the sub listener:
// clients reach it through a reverse proxy, and ufw closing the listener is deliberate.
func subBehindProxy(subPort int) bool {
	raw, err := (&SettingService{}).GetSubURI()
	if err != nil || strings.TrimSpace(raw) == "" {
		return false
	}
	uri, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || uri.Host == "" {
		return false
	}
	port := uri.Port()
	if port == "" {
		port = map[string]string{"https": "443", "http": "80"}[uri.Scheme]
	}
	return port != strconv.Itoa(subPort)
}

func listenIsLocal(listen string) bool {
	if strings.HasPrefix(listen, "/") || strings.HasPrefix(listen, "@") || listen == "localhost" {
		return true
	}
	ip := net.ParseIP(listen)
	return ip != nil && ip.IsLoopback()
}

// AllowFirewallPort opens a port in ufw for every source, the fix the config check offers for
// a port_firewalled problem. proto is "tcp", "udp" or "" for both.
func AllowFirewallPort(port int, proto string) error {
	if port < 1 || port > 65535 {
		return fmt.Errorf("invalid port %d", port)
	}
	rule := strconv.Itoa(port)
	switch proto {
	case "":
	case "tcp", "udp":
		rule += "/" + proto
	default:
		return fmt.Errorf("invalid protocol %q", proto)
	}
	if !currentUfwState().active {
		return errors.New("ufw is not active on this server")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "ufw", "allow", rule, "comment", "opened from the panel").CombinedOutput()
	// The next check must see the rule just added, not the cached reading.
	ufwCache.Lock()
	ufwCache.at = time.Time{}
	ufwCache.Unlock()
	if err != nil {
		return fmt.Errorf("ufw allow %s: %w: %s", rule, err, strings.TrimSpace(string(out)))
	}
	// Pulse lists closed ports from its own cache; the port just opened must leave it now.
	refreshFirewallStatus()
	return nil
}
