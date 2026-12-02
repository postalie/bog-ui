package sub

import (
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/util/json_util"
)

func applySquadClientRoutes(configs []json_util.RawMessage, sources []subConfigEntry, squad *model.Squad) error {
	if squad == nil {
		return nil
	}
	var rules []any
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
		rules = append(rules, map[string]any{"type": "field", "domain": item.Domains, "outboundTag": tag})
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

// applySquadJsonPatch merges the squad's JSON patch into every config of the subscription.
func applySquadJsonPatch(configs []json_util.RawMessage, squad *model.Squad) error {
	if squad == nil || squad.JsonPatch == "" {
		return nil
	}
	var patch map[string]any
	if err := json.Unmarshal([]byte(squad.JsonPatch), &patch); err != nil {
		return fmt.Errorf("squad %q JSON patch: %w", squad.Name, err)
	}
	for i, raw := range configs {
		var config map[string]any
		if err := json.Unmarshal(raw, &config); err != nil {
			return err
		}
		mergeJsonPatch(config, patch)
		encoded, err := json.Marshal(config)
		if err != nil {
			return err
		}
		configs[i] = encoded
	}
	return nil
}

// mergeJsonPatch merges objects key by key and replaces everything else; null deletes a key
// and "+key" appends its array to the array at key, e.g. "routing": {"+rules": [...]}.
func mergeJsonPatch(target, patch map[string]any) {
	for key, value := range patch {
		if name, ok := strings.CutPrefix(key, "+"); ok && name != "" {
			if items, isArray := value.([]any); isArray {
				existing, _ := target[name].([]any)
				target[name] = append(slices.Clip(existing), cloneJsonValue(items).([]any)...)
				continue
			}
		}
		if value == nil {
			delete(target, key)
			continue
		}
		if object, isObject := value.(map[string]any); isObject {
			current, ok := target[key].(map[string]any)
			if !ok {
				current = map[string]any{}
				target[key] = current
			}
			mergeJsonPatch(current, object)
			continue
		}
		target[key] = cloneJsonValue(value)
	}
}

// cloneJsonValue deep-copies a decoded JSON value so configs never share patch maps.
func cloneJsonValue(value any) any {
	switch v := value.(type) {
	case map[string]any:
		out := make(map[string]any, len(v))
		for key, item := range v {
			out[key] = cloneJsonValue(item)
		}
		return out
	case []any:
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = cloneJsonValue(item)
		}
		return out
	default:
		return v
	}
}
