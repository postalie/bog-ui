package sub

import (
	"encoding/json"
	"fmt"
	"maps"
	"slices"

	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/util/json_util"
)

// squadRoute is one client route turned into Xray rules, with the configs it applies to.
type squadRoute struct {
	rules []any
	// target is the bog-route-<id> outbound a key route needs; "" for direct and block.
	target string
	// scope holds SlotRefs; empty applies the route to every config.
	scope  []string
	needIP bool
}

// squadRoutes are a squad's client routes, resolved once per subscription.
type squadRoutes struct {
	routes  []squadRoute
	targets map[string]map[string]any
}

func planSquadRoutes(sources []subConfigEntry, squad *model.Squad) (*squadRoutes, error) {
	plan := &squadRoutes{targets: map[string]map[string]any{}}
	if squad == nil {
		return plan, nil
	}
	for _, item := range squad.Items {
		if item.Type != model.SquadItemRoute {
			continue
		}
		route := squadRoute{scope: item.Scope}
		tag := item.Target
		if tag == "key" {
			tag = fmt.Sprintf("bog-route-%d", item.InboundId)
			if plan.targets[tag] == nil {
				proxy := keyProxyOutbound(sources, item.InboundId)
				if proxy == nil {
					return nil, fmt.Errorf("client route key %d has no available Xray outbound", item.InboundId)
				}
				proxy["tag"] = tag
				plan.targets[tag] = proxy
			}
			route.target = tag
		}
		// One Xray rule ANDs its fields, so domains and IPs each get a rule of their own.
		if len(item.Domains) > 0 {
			route.rules = append(route.rules, map[string]any{"type": "field", "domain": item.Domains, "outboundTag": tag})
		}
		if len(item.IPs) > 0 {
			route.rules = append(route.rules, map[string]any{"type": "field", "ip": item.IPs, "outboundTag": tag})
			route.needIP = true
		}
		plan.routes = append(plan.routes, route)
	}
	return plan, nil
}

func keyProxyOutbound(sources []subConfigEntry, inboundId int) map[string]any {
	for _, source := range sources {
		if source.kind != 0 || source.id != inboundId {
			continue
		}
		for _, raw := range source.configs {
			if proxy := extractProxyOutbound(raw); proxy != nil {
				return maps.Clone(proxy)
			}
		}
	}
	return nil
}

// apply puts the routes that reach slot in front of each config's own rules, in squad order.
func (p *squadRoutes) apply(configs []json_util.RawMessage, slot string) error {
	var rules []any
	var tags []string
	needIP := false
	for _, route := range p.routes {
		if len(route.scope) > 0 && !slices.Contains(route.scope, slot) {
			continue
		}
		rules = append(rules, route.rules...)
		if route.target != "" && !slices.Contains(tags, route.target) {
			tags = append(tags, route.target)
		}
		needIP = needIP || route.needIP
	}
	if len(rules) == 0 {
		return nil
	}
	slices.Sort(tags)
	for i, raw := range configs {
		var config map[string]any
		if err := json.Unmarshal(raw, &config); err != nil {
			return err
		}
		outbounds, _ := config["outbounds"].([]any)
		for _, tag := range tags {
			for _, existing := range outbounds {
				if object, ok := existing.(map[string]any); ok && object["tag"] == tag {
					return fmt.Errorf("outbound tag %s is reserved for client routing", tag)
				}
			}
			outbounds = append(outbounds, p.targets[tag])
		}
		config["outbounds"] = outbounds
		routing, _ := config["routing"].(map[string]any)
		if routing == nil {
			routing = map[string]any{}
		}
		// AsIs never resolves a domain, so an IP route would only catch connections to raw IPs.
		if strategy, _ := routing["domainStrategy"].(string); needIP && (strategy == "" || strategy == "AsIs") {
			routing["domainStrategy"] = "IPIfNonMatch"
		}
		existing, _ := routing["rules"].([]any)
		routing["rules"] = append(append([]any{}, rules...), existing...)
		config["routing"] = routing
		encoded, err := json.Marshal(config)
		if err != nil {
			return err
		}
		configs[i] = encoded
	}
	return nil
}
