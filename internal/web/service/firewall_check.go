package service

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ufwRule is one inbound rule of `ufw status verbose` that applies to every source.
type ufwRule struct {
	ranges [][2]int
	proto  string // "" matches tcp and udp
	allow  bool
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

// parseUfwRule reads "To  Action  From" columns; rules for one source address, an
// interface or an app profile name are left out, as are outgoing ones and v6 duplicates.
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
	if len(cols) < 3 || strings.Contains(cols[0], "(v6)") || !strings.HasPrefix(cols[2], "Anywhere") {
		return ufwRule{}, false
	}
	action := strings.Fields(cols[1])
	if len(action) == 0 || (len(action) > 1 && action[1] != "IN") {
		return ufwRule{}, false
	}
	rule := ufwRule{allow: action[0] == "ALLOW" || action[0] == "LIMIT"}
	to := cols[0]
	if to == "Anywhere" {
		rule.ranges = [][2]int{{1, 65535}}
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

// allows applies ufw's own order: the first matching rule decides, then the default policy.
func (s ufwState) allows(port int, proto string) bool {
	if !s.active {
		return true
	}
	for _, rule := range s.rules {
		if rule.proto != "" && rule.proto != proto {
			continue
		}
		for _, r := range rule.ranges {
			if port >= r[0] && port <= r[1] {
				return rule.allow
			}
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
	state := currentUfwState()
	var closed []string
	for _, transport := range []struct {
		bit   transportBits
		proto string
	}{{transportTCP, "tcp"}, {transportUDP, "udp"}} {
		if transports&transport.bit != 0 && !state.allows(port, transport.proto) {
			closed = append(closed, transport.proto)
		}
	}
	if len(closed) == 0 {
		return nil
	}
	rule, proto := strconv.Itoa(port), ""
	if len(closed) == 1 {
		proto = closed[0]
		rule += "/" + proto
	}
	return []ConfigProblem{{
		Source:  "firewall",
		Code:    "port_firewalled",
		Params:  map[string]string{"tag": tag, "port": strconv.Itoa(port), "proto": proto, "rule": rule},
		Message: "inbound \"" + tag + "\": port " + rule + " is closed by the ufw firewall",
	}}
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
	return nil
}
