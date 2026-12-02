package sourcepolicy

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/netip"
	"sort"
	"strconv"
	"strings"
)

func Compile(inbound string, policy Policy, datasets map[string][]string) ([]map[string]any, error) {
	if policy.Mode != "allow" && policy.Mode != "deny" {
		return nil, fmt.Errorf("inbound %s: ACL mode must be allow or deny", inbound)
	}
	networks := append([]string{}, policy.Networks...)
	for _, asn := range policy.ASNs {
		asn = strings.ToUpper(asn)
		number, err := strconv.ParseUint(strings.TrimPrefix(asn, "AS"), 10, 32)
		if err != nil || number == 0 {
			return nil, fmt.Errorf("invalid ASN %q", asn)
		}
		asn = "AS" + strconv.FormatUint(number, 10)
		cidrs := datasets[asn]
		if len(cidrs) == 0 {
			return nil, fmt.Errorf("%s has no network dataset; refusing to ignore ACL", asn)
		}
		networks = append(networks, cidrs...)
	}
	prefixes := make([]netip.Prefix, 0, len(networks))
	for _, raw := range networks {
		prefix, err := netip.ParsePrefix(raw)
		if err != nil {
			ip, e := netip.ParseAddr(raw)
			if e != nil || ip.Zone() != "" {
				return nil, fmt.Errorf("invalid source IP/CIDR %q", raw)
			}
			prefix = netip.PrefixFrom(ip.Unmap(), ip.Unmap().BitLen())
		}
		if prefix.Addr().Is4In6() {
			return nil, fmt.Errorf("use IPv4 notation for %q", raw)
		}
		prefixes = append(prefixes, prefix.Masked())
	}
	if policy.Mode == "allow" {
		if len(prefixes) == 0 {
			return nil, fmt.Errorf("inbound %s: allowlist is empty", inbound)
		}
		var blocked []netip.Prefix
		for _, root := range []netip.Prefix{netip.MustParsePrefix("0.0.0.0/0"), netip.MustParsePrefix("::/0")} {
			blocked = append(blocked, subtractPrefixes(root, prefixes)...)
		}
		prefixes = blocked
	}
	if len(prefixes) == 0 {
		return nil, nil
	}
	sources := make([]string, 0, len(prefixes))
	seen := map[string]bool{}
	for _, prefix := range prefixes {
		s := prefix.String()
		if !seen[s] {
			seen[s] = true
			sources = append(sources, s)
		}
	}
	sort.Strings(sources)
	return []map[string]any{{"type": "field", "inboundTag": []string{inbound}, "source": sources, "outboundTag": BlockTag}}, nil
}

func subtractPrefixes(root netip.Prefix, allowed []netip.Prefix) []netip.Prefix {
	var overlapping []netip.Prefix
	for _, p := range allowed {
		if p.Addr().BitLen() != root.Addr().BitLen() {
			continue
		}
		if p.Bits() <= root.Bits() && p.Contains(root.Addr()) {
			return nil
		}
		if root.Contains(p.Addr()) {
			overlapping = append(overlapping, p)
		}
	}
	if len(overlapping) == 0 {
		return []netip.Prefix{root}
	}
	bits := root.Bits() + 1
	a := netip.PrefixFrom(root.Addr(), bits)
	var b netip.Prefix
	if root.Addr().Is4() {
		v := root.Addr().As4()
		index := root.Bits()
		v[index/8] |= byte(1 << (7 - index%8))
		b = netip.PrefixFrom(netip.AddrFrom4(v), bits)
	} else {
		v := root.Addr().As16()
		index := root.Bits()
		v[index/8] |= byte(1 << (7 - index%8))
		b = netip.PrefixFrom(netip.AddrFrom16(v), bits)
	}
	return append(subtractPrefixes(a, overlapping), subtractPrefixes(b, overlapping)...)
}

const BlockTag = "bog-source-denied"

type Policy struct {
	Mode     string   `json:"mode"`
	Networks []string `json:"networks,omitempty"`
	ASNs     []string `json:"asns,omitempty"`
}

func FromJSON(tag, raw string, datasets map[string][]string) ([]map[string]any, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	if len(raw) > 32768 {
		return nil, fmt.Errorf("source policy is too large")
	}
	var policy Policy
	decoder := json.NewDecoder(bytes.NewBufferString(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&policy); err != nil {
		return nil, err
	}
	var extra any
	if decoder.Decode(&extra) != io.EOF {
		return nil, fmt.Errorf("source policy must contain one object")
	}
	if len(policy.Networks)+len(policy.ASNs) > 2048 {
		return nil, fmt.Errorf("source policy has too many entries")
	}
	return Compile(tag, policy, datasets)
}

func ParseDatasets(raw string) (map[string][]string, error) {
	result := map[string][]string{}
	if strings.TrimSpace(raw) == "" {
		return result, nil
	}
	if err := json.Unmarshal([]byte(raw), &result); err != nil {
		return nil, err
	}
	for key, networks := range result {
		if !strings.HasPrefix(key, "AS") {
			return nil, fmt.Errorf("ASN keys must use AS123 notation")
		}
		if _, err := strconv.ParseUint(strings.TrimPrefix(key, "AS"), 10, 32); err != nil {
			return nil, fmt.Errorf("invalid ASN key %s", key)
		}
		if _, err := Compile("validate", Policy{Mode: "deny", Networks: networks}, nil); err != nil {
			return nil, err
		}
	}
	return result, nil
}
