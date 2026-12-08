package sub

import (
	"bytes"
	"encoding/json"
	"slices"

	"github.com/mhsanaei/3x-ui/v3/internal/util/json_util"
)

// jsonDocLead is the order a config's top-level keys open with: its name, then the routing
// with its balancers and rules and the balancer probes, then the outbounds; the rest follows.
var jsonDocLead = []string{"remarks", "routing", "burstObservatory", "observatory", "outbounds"}

// jsonRoutingLead puts a routing's balancers ahead of its rules.
var jsonRoutingLead = []string{"domainStrategy", "balancers", "rules"}

// orderJsonDoc rewrites one client config with its keys in reading order; Go would sort them,
// burying the routing below the outbounds. Anything that is no JSON object stays as it is.
func orderJsonDoc(doc json_util.RawMessage) json_util.RawMessage {
	var fields map[string]json.RawMessage
	if json.Unmarshal(doc, &fields) != nil || fields == nil {
		return doc
	}
	if routing, ok := fields["routing"]; ok {
		var inner map[string]json.RawMessage
		if json.Unmarshal(routing, &inner) == nil && inner != nil {
			fields["routing"] = writeOrderedObject(inner, jsonRoutingLead)
		}
	}
	var out bytes.Buffer
	if json.Indent(&out, writeOrderedObject(fields, jsonDocLead), "", "  ") != nil {
		return doc
	}
	return out.Bytes()
}

func writeOrderedObject(fields map[string]json.RawMessage, lead []string) json.RawMessage {
	keys := make([]string, 0, len(fields))
	for key := range fields {
		if !slices.Contains(lead, key) {
			keys = append(keys, key)
		}
	}
	slices.Sort(keys)
	var buf bytes.Buffer
	buf.WriteByte('{')
	first := true
	for _, key := range append(slices.Clone(lead), keys...) {
		value, ok := fields[key]
		if !ok {
			continue
		}
		if !first {
			buf.WriteByte(',')
		}
		first = false
		name, _ := json.Marshal(key)
		buf.Write(name)
		buf.WriteByte(':')
		buf.Write(value)
	}
	buf.WriteByte('}')
	return buf.Bytes()
}
