package model

import (
	"encoding/json"
	"strings"
)

// MaxRouteVariantRoute keeps routes under 0x1000: an RFC 4122 UUID's version nibble puts its own
// 3rd group at 0x1000 or above, so a client's unmodified UUID never matches a variant rule.
const MaxRouteVariantRoute = 0x0fff

// MaxRouteVariantNameLen bounds the name appended to every variant link's remark.
const MaxRouteVariantNameLen = 64

// Route variant target kinds, written "<kind>:<tag>".
const (
	RouteTargetInbound  = "inbound"
	RouteTargetOutbound = "outbound"
	RouteTargetBalancer = "balancer"
)

// RouteVariant is one route of a VLESS front: a client puts Route into its UUID's 3rd group,
// which Xray zeroes before auth and exposes to routing as vlessRoute.
type RouteVariant struct {
	Route  int    `json:"route" example:"1"`
	Name   string `json:"name" example:"Direct"`
	Target string `json:"target" example:"outbound:direct"`
}

// ParseRouteVariants decodes the stored column; blank means no variants.
func ParseRouteVariants(raw string) ([]RouteVariant, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	var variants []RouteVariant
	if err := json.Unmarshal([]byte(raw), &variants); err != nil {
		return nil, err
	}
	return variants, nil
}

// RouteVariantList is the inbound's variants; nil off VLESS or for a value the save path refused.
func (i *Inbound) RouteVariantList() []RouteVariant {
	if i.Protocol != VLESS {
		return nil
	}
	variants, err := ParseRouteVariants(i.RouteVariants)
	if err != nil {
		return nil
	}
	return variants
}

// SplitRouteTarget splits "<kind>:<tag>"; ok is false for an unknown kind or an empty tag.
func SplitRouteTarget(target string) (kind, tag string, ok bool) {
	kind, tag, found := strings.Cut(target, ":")
	if !found || tag == "" {
		return "", "", false
	}
	switch kind {
	case RouteTargetInbound, RouteTargetOutbound, RouteTargetBalancer:
		return kind, tag, true
	}
	return "", "", false
}
