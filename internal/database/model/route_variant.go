package model

import (
	"encoding/json"
	"strings"
)

// Routes take 3rd-group values no RFC 9562 UUID carries as its own: version 0 (below 0x1000) or the
// undefined versions 9-15 (0x9000 up), so a client's unmodified UUID never matches a variant rule.
const (
	MaxLegacyRouteVariantRoute = 0x0fff
	MinRandomRouteVariantRoute = 0x9000
	MaxRouteVariantRoute       = 0xffff
)

// ValidRouteVariantRoute reports whether route is a usable variant number.
func ValidRouteVariantRoute(route int) bool {
	return (route >= 1 && route <= MaxLegacyRouteVariantRoute) || (route >= MinRandomRouteVariantRoute && route <= MaxRouteVariantRoute)
}

// MaxRouteVariantNameLen bounds the name appended to every variant link's remark.
const MaxRouteVariantNameLen = 64

// Route variant target kinds, written "<kind>:<tag>"; a bridge names the target inbound by id.
const (
	RouteTargetInbound  = "inbound"
	RouteTargetOutbound = "outbound"
	RouteTargetBalancer = "balancer"
	RouteTargetBridge   = "bridge"
)

// RouteVariant is one route of a VLESS front: a client puts Route into its UUID's 3rd group,
// which Xray zeroes before auth and exposes to routing as vlessRoute.
type RouteVariant struct {
	Route  int    `json:"route" example:"1"`
	Name   string `json:"name" example:"Direct"`
	Target string `json:"target" example:"outbound:direct"`
	// Outbound is the bridge outbound the master renders for a node front; only node sync sets it.
	Outbound json.RawMessage `json:"outbound,omitempty"`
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
	case RouteTargetInbound, RouteTargetOutbound, RouteTargetBalancer, RouteTargetBridge:
		return kind, tag, true
	}
	return "", "", false
}
