package sub

import (
	"maps"
	"slices"
	"strconv"
	"strings"

	"github.com/google/uuid"

	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
)

// xray reads the route from UUID bytes 6-7 (net.PortFromBytes) and masks them to
// zero before auth, so baking a 0-65535 value into the 3rd group routes without
// breaking the user match. Empty/invalid/non-UUID input is returned unchanged.
func applyVlessRoute(id, route string) string {
	route = strings.TrimSpace(route)
	if route == "" {
		return id
	}
	n, err := strconv.Atoi(route)
	if err != nil || n < 0 || n > 65535 {
		return id
	}
	u, err := uuid.Parse(id)
	if err != nil {
		return id
	}
	u[6] = byte(n >> 8)
	u[7] = byte(n)
	return u.String()
}

func hostVlessRoute(ep map[string]any) string {
	v, _ := ep["vlessRoute"].(string)
	return v
}

// routeVariantNameKey carries a variant endpoint's name to endpointRemark; never rendered as a param.
const routeVariantNameKey = "routeVariantName"

// routeVariantEndpoints adds, after the given endpoints, one copy of each per route variant;
// an endpoint with its own vlessRoute (a host pinning a route) is never multiplied.
func routeVariantEndpoints(inbound *model.Inbound, eps []any) []any {
	variants := inbound.RouteVariantList()
	if len(variants) == 0 {
		return eps
	}
	out := slices.Clip(eps)
	if inbound.SquadHidesOwn {
		out = nil
	}
	for _, variant := range variants {
		for _, raw := range eps {
			ep, ok := raw.(map[string]any)
			if !ok || hostVlessRoute(ep) != "" {
				continue
			}
			cp := maps.Clone(ep)
			cp["vlessRoute"] = strconv.Itoa(variant.Route)
			cp[routeVariantNameKey] = variant.Name
			out = append(out, cp)
		}
	}
	return out
}

// isRouteVariantEndpoint reports an endpoint routeVariantEndpoints added.
func isRouteVariantEndpoint(ep map[string]any) bool {
	_, ok := ep[routeVariantNameKey]
	return ok
}

// squadRouteName is the squad's own name for a variant endpoint's route, "" when it has none.
func squadRouteName(inbound *model.Inbound, ep map[string]any) string {
	if !isRouteVariantEndpoint(ep) || len(inbound.SquadRouteNames) == 0 {
		return ""
	}
	route, err := strconv.Atoi(hostVlessRoute(ep))
	if err != nil {
		return ""
	}
	return inbound.SquadRouteNames[route]
}

// renamedInbound is inbound under another name, so a remark template renders that name instead.
func renamedInbound(inbound *model.Inbound, name string) *model.Inbound {
	renamed := *inbound
	renamed.Remark = name
	return &renamed
}

// routeVariantRemark is the remark of a variant entry: its base remark and the variant name.
func routeVariantRemark(remark, name string) string {
	if remark == "" {
		return name
	}
	return remark + " · " + name
}
