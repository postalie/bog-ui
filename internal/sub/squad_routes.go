package sub

import (
	"encoding/json"
	"fmt"
	"maps"
	"slices"

	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/util/json_util"
)

func applySquadClientRoutes(configs []json_util.RawMessage, sources []subConfigEntry, squad *model.Squad) error {
	if squad == nil {
		return nil
	}
	var rules []any
	resolveForIP := false
	targets := map[string]map[string]any{}
	for _, item := range squad.Items {
		if item.Type != model.SquadItemRoute {
			continue
		}
		tag := item.Target
		if tag == "key" {
			tag = fmt.Sprintf("bog-route-%d", item.InboundId)
			if targets[tag] == nil {
				for _, source := range sources {
					if source.kind != 0 || source.id != item.InboundId {
						continue
					}
					for _, raw := range source.configs {
						if proxy := extractProxyOutbound(raw); proxy != nil {
							targets[tag] = maps.Clone(proxy)
							targets[tag]["tag"] = tag
							break
						}
					}
					if targets[tag] != nil {
						break
					}
				}
				if targets[tag] == nil {
					return fmt.Errorf("client route key %d has no available Xray outbound", item.InboundId)
				}
			}
		}
		// One Xray rule ANDs its fields, so domains and IPs each get a rule of their own.
		if len(item.Domains) > 0 {
			rules = append(rules, map[string]any{"type": "field", "domain": item.Domains, "outboundTag": tag})
		}
		if len(item.IPs) > 0 {
			rules = append(rules, map[string]any{"type": "field", "ip": item.IPs, "outboundTag": tag})
			resolveForIP = true
		}
	}
	if len(rules) == 0 {
		return nil
	}
	tags := slices.Sorted(maps.Keys(targets))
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
			outbounds = append(outbounds, targets[tag])
		}
		config["outbounds"] = outbounds
		routing, _ := config["routing"].(map[string]any)
		if routing == nil {
			routing = map[string]any{}
		}
		// AsIs never resolves a domain, so an IP route would only catch connections to raw IPs.
		if strategy, _ := routing["domainStrategy"].(string); resolveForIP && (strategy == "" || strategy == "AsIs") {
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
