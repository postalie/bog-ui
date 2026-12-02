package maskcompat

import (
	"maps"
	"strings"
)

// fragmentRangeKeys are the single ranges a fragment mask carries in the shape every
// xray-core version reads; per-segment lengths/delays arrays crash older cores.
var fragmentRangeKeys = []string{"packets", "length", "delay", "maxSplit"}

// StrictFragments rewrites every fragment mask of a finalmask in place to single ranges.
func StrictFragments(finalmask any) bool {
	fm, _ := finalmask.(map[string]any)
	masks, _ := fm["tcp"].([]any)
	changed := false
	for _, raw := range masks {
		mask, _ := raw.(map[string]any)
		if mask == nil || mask["type"] != "fragment" {
			continue
		}
		if settings, _ := mask["settings"].(map[string]any); settings != nil && strictFragmentSettings(settings) {
			changed = true
		}
	}
	return changed
}

// WithStrictFragments is StrictFragments on a copy, for a finalmask other requests share.
func WithStrictFragments(finalmask map[string]any) map[string]any {
	masks, ok := finalmask["tcp"].([]any)
	if !ok {
		return finalmask
	}
	out := maps.Clone(finalmask)
	copied := make([]any, len(masks))
	for i, raw := range masks {
		mask, ok := raw.(map[string]any)
		if !ok {
			copied[i] = raw
			continue
		}
		mask = maps.Clone(mask)
		if settings, ok := mask["settings"].(map[string]any); ok {
			mask["settings"] = maps.Clone(settings)
		}
		copied[i] = mask
	}
	out["tcp"] = copied
	StrictFragments(out)
	return out
}

// strictFragmentSettings folds lengths/delays into their last entry, the one xray applies to
// every later segment, and drops blank ranges the core cannot parse.
func strictFragmentSettings(settings map[string]any) bool {
	changed := false
	for list, single := range map[string]string{"lengths": "length", "delays": "delay"} {
		values, found := settings[list]
		if !found {
			continue
		}
		if current, _ := settings[single].(string); strings.TrimSpace(current) == "" {
			if last, ok := lastRange(values); ok {
				settings[single] = last
			}
		}
		delete(settings, list)
		changed = true
	}
	for _, key := range fragmentRangeKeys {
		value, found := settings[key]
		if !found {
			continue
		}
		switch v := value.(type) {
		case string:
			if trimmed := strings.TrimSpace(v); trimmed == "" {
				delete(settings, key)
				changed = true
			} else if trimmed != v {
				settings[key] = trimmed
				changed = true
			}
		case float64, int, int64:
		default:
			delete(settings, key)
			changed = true
		}
	}
	return changed
}

func lastRange(value any) (string, bool) {
	ranges, _ := value.([]any)
	for i := len(ranges) - 1; i >= 0; i-- {
		if s, ok := ranges[i].(string); ok && strings.TrimSpace(s) != "" {
			return strings.TrimSpace(s), true
		}
	}
	return "", false
}
