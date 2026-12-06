package service

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"gorm.io/gorm"

	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/logger"
	"github.com/mhsanaei/3x-ui/v3/internal/util/common"
	"github.com/mhsanaei/3x-ui/v3/internal/util/json_util"
	"github.com/mhsanaei/3x-ui/v3/internal/xray"
)

// normalizeRouteVariants validates inbound.RouteVariants and stores it canonically. A master's
// push skips the existence checks: its targets may arrive later in the same reconcile.
func normalizeRouteVariants(tx *gorm.DB, inbound *model.Inbound, fromNodeSync bool) error {
	variants, err := model.ParseRouteVariants(inbound.RouteVariants)
	if err != nil {
		return common.NewErrorf("routeVariants must be a JSON array of {route, name, target}: %v", err)
	}
	if len(variants) == 0 {
		inbound.RouteVariants = ""
		return nil
	}
	if inbound.Protocol != model.VLESS {
		return common.NewError("routes by UUID are available on VLESS inbounds only")
	}
	seen := make(map[int]bool, len(variants))
	for i := range variants {
		v := &variants[i]
		v.Name = strings.TrimSpace(v.Name)
		v.Target = strings.TrimSpace(v.Target)
		if !model.ValidRouteVariantRoute(v.Route) {
			return common.NewErrorf("route %04x must be 0001-0fff or 9000-ffff (hex)", v.Route)
		}
		if seen[v.Route] {
			return common.NewErrorf("route %04x is used twice", v.Route)
		}
		seen[v.Route] = true
		if v.Name == "" || utf8.RuneCountInString(v.Name) > model.MaxRouteVariantNameLen {
			return common.NewErrorf("route %04x needs a name of 1-%d characters", v.Route, model.MaxRouteVariantNameLen)
		}
		kind, tag, ok := model.SplitRouteTarget(v.Target)
		if !ok {
			return common.NewErrorf("route %04x target %q must be inbound:<tag>, outbound:<tag>, balancer:<tag> or bridge:<inbound id>", v.Route, v.Target)
		}
		if fromNodeSync {
			continue
		}
		v.Outbound = nil
		if err := checkRouteVariantTarget(tx, inbound, kind, tag); err != nil {
			return common.NewErrorf("route %04x: %v", v.Route, err)
		}
	}
	encoded, err := json.Marshal(variants)
	if err != nil {
		return err
	}
	inbound.RouteVariants = string(encoded)
	return nil
}

func checkRouteVariantTarget(tx *gorm.DB, front *model.Inbound, kind, tag string) error {
	if kind == model.RouteTargetBridge {
		return checkBridgeTarget(tx, front, tag)
	}
	if kind != model.RouteTargetInbound {
		// A node's outbounds and balancers live in its own template; the node logs a missing one.
		if front.NodeID != nil {
			return nil
		}
		outbounds, balancers, err := localRoutingTargets()
		if err != nil {
			return err
		}
		if kind == model.RouteTargetOutbound && !outbounds[tag] {
			return fmt.Errorf("outbound %q does not exist", tag)
		}
		if kind == model.RouteTargetBalancer && !balancers[tag] {
			return fmt.Errorf("balancer %q does not exist", tag)
		}
		return nil
	}
	target, err := sameBoxInboundByTag(tx, front.NodeID, tag)
	if err != nil {
		return err
	}
	if target == nil {
		return fmt.Errorf("inbound %q does not exist on the same server as this inbound", tag)
	}
	if target.Id == front.Id || target.Tag == front.Tag {
		return errors.New("an inbound cannot route to itself")
	}
	if !target.Enable {
		return fmt.Errorf("inbound %q is disabled", tag)
	}
	if servedOutsideXray(target.Protocol) {
		return fmt.Errorf("inbound %q is not served by Xray and has no routing of its own", tag)
	}
	return nil
}

// sameBoxInboundByTag finds an inbound on the same box, tolerating the central n<id>- alias a
// node inbound may carry on only one of the two panels.
func sameBoxInboundByTag(tx *gorm.DB, nodeID *int, tag string) (*model.Inbound, error) {
	if tx == nil {
		tx = database.GetDB()
	}
	candidates := []string{tag}
	q := tx.Model(&model.Inbound{})
	if nodeID == nil {
		q = q.Where("node_id IS NULL")
	} else {
		prefix := nodeTagPrefix(nodeID)
		if bare, ok := strings.CutPrefix(tag, prefix); ok {
			candidates = append(candidates, bare)
		} else {
			candidates = append(candidates, prefix+tag)
		}
		q = q.Where("node_id = ?", *nodeID)
	}
	var rows []model.Inbound
	if err := q.Where("tag IN ?", candidates).Find(&rows).Error; err != nil {
		return nil, err
	}
	for _, want := range candidates {
		for i := range rows {
			if rows[i].Tag == want {
				return &rows[i], nil
			}
		}
	}
	return nil, nil
}

// sameBoxTag compares two tags of one box, ignoring the central n<id>- alias of a node inbound.
func sameBoxTag(nodeID *int, a, b string) bool {
	if nodeID == nil {
		return a == b
	}
	prefix := nodeTagPrefix(nodeID)
	return strings.TrimPrefix(a, prefix) == strings.TrimPrefix(b, prefix)
}

// localRoutingTargets lists the outbound and balancer tags this panel's Xray config can route to.
func localRoutingTargets() (outbounds, balancers map[string]bool, err error) {
	tpl, err := (&SettingService{}).GetXrayConfigTemplate()
	if err != nil {
		return nil, nil, err
	}
	var cfg struct {
		Outbounds []struct {
			Tag string `json:"tag"`
		} `json:"outbounds"`
		Routing struct {
			Balancers []struct {
				Tag string `json:"tag"`
			} `json:"balancers"`
		} `json:"routing"`
	}
	if err := json.Unmarshal([]byte(tpl), &cfg); err != nil {
		return nil, nil, fmt.Errorf("xray template is unparsable: %w", err)
	}
	outbounds = make(map[string]bool, len(cfg.Outbounds))
	for _, ob := range cfg.Outbounds {
		outbounds[ob.Tag] = true
	}
	if subTags, err := (&OutboundSubscriptionService{}).AllActiveOutboundTags(); err == nil {
		for _, tag := range subTags {
			outbounds[tag] = true
		}
	}
	balancers = make(map[string]bool, len(cfg.Routing.Balancers))
	for _, b := range cfg.Routing.Balancers {
		balancers[b.Tag] = true
	}
	return outbounds, balancers, nil
}

// renameRouteVariantTargets follows an inbound's tag rename in the fronts on its box that route to it.
func renameRouteVariantTargets(tx *gorm.DB, nodeID *int, oldTag, newTag string) error {
	q := tx.Model(&model.Inbound{}).Where("route_variants <> ?", "")
	if nodeID == nil {
		q = q.Where("node_id IS NULL")
	} else {
		q = q.Where("node_id = ?", *nodeID)
	}
	var fronts []model.Inbound
	if err := q.Find(&fronts).Error; err != nil {
		return err
	}
	for i := range fronts {
		variants := fronts[i].RouteVariantList()
		changed := false
		for j := range variants {
			if kind, tag, ok := model.SplitRouteTarget(variants[j].Target); ok && kind == model.RouteTargetInbound && sameBoxTag(nodeID, tag, oldTag) {
				variants[j].Target = model.RouteTargetInbound + ":" + newTag
				changed = true
			}
		}
		if !changed {
			continue
		}
		encoded, err := json.Marshal(variants)
		if err != nil {
			return err
		}
		if err := tx.Model(&model.Inbound{}).Where("id = ?", fronts[i].Id).Update("route_variants", string(encoded)).Error; err != nil {
			return err
		}
	}
	return nil
}

// routeVariantsTouch reports whether a change to these inbounds alters this box's generated
// variant rules: one is a local front, or a local front routes to one of them.
func routeVariantsTouch(inbounds ...*model.Inbound) bool {
	tags := make(map[string]bool, len(inbounds))
	for _, ib := range inbounds {
		if ib == nil || ib.NodeID != nil {
			continue
		}
		if len(ib.RouteVariantList()) > 0 {
			return true
		}
		tags[ib.Tag] = true
	}
	if len(tags) == 0 {
		return false
	}
	var fronts []model.Inbound
	if err := database.GetDB().Model(&model.Inbound{}).
		Where("node_id IS NULL AND route_variants <> ?", "").Find(&fronts).Error; err != nil {
		logger.Warning("route variants: list fronts failed:", err)
		return true
	}
	for i := range fronts {
		for _, v := range fronts[i].RouteVariantList() {
			if kind, tag, ok := model.SplitRouteTarget(v.Target); ok && kind == model.RouteTargetInbound && tags[tag] {
				return true
			}
		}
	}
	return false
}

// applyRouteVariantRules regenerates the variant rules now when a change touched them; a pending
// restart rebuilds the whole config anyway.
func applyRouteVariantRules(needRestart bool, inbounds ...*model.Inbound) {
	if needRestart || !routeVariantsTouch(inbounds...) {
		return
	}
	(&XrayService{}).ReconcileNow()
}

// injectRouteVariantRules puts local fronts' variant rules first. An inbound target is inlined, not
// looped back: the core re-wraps user stats on a loopback's second dispatch, counting traffic twice.
func injectRouteVariantRules(cfg *xray.Config, inbounds []*model.Inbound) {
	var fronts []*model.Inbound
	local := make(map[string]*model.Inbound, len(inbounds))
	for _, ib := range inbounds {
		if ib.NodeID != nil {
			continue
		}
		local[ib.Tag] = ib
		if ib.Enable && len(ib.RouteVariantList()) > 0 {
			fronts = append(fronts, ib)
		}
	}
	if len(fronts) == 0 {
		return
	}
	routing := map[string]any{}
	if len(cfg.RouterConfig) > 0 {
		if err := json.Unmarshal(cfg.RouterConfig, &routing); err != nil {
			logger.Warning("route variants: routing section is unparsable, skipping:", err)
			return
		}
	}
	active := make(map[string]bool, len(cfg.InboundConfigs))
	for i := range cfg.InboundConfigs {
		active[cfg.InboundConfigs[i].Tag] = true
	}
	rules, _ := routing["rules"].([]any)
	defaultOutbound := firstOutboundTag(cfg.OutboundConfigs)
	var added []any
	for _, front := range fronts {
		if !active[front.Tag] {
			continue
		}
		for _, v := range front.RouteVariantList() {
			kind, tag, ok := model.SplitRouteTarget(v.Target)
			if !ok {
				continue
			}
			route := strconv.Itoa(v.Route)
			match := map[string]any{"type": "field", "inboundTag": []any{front.Tag}, "vlessRoute": route}
			skip := func(reason string) {
				logger.Warningf("route variants: inbound %q route %04x (%s): %s, skipping", front.Tag, v.Route, v.Target, reason)
			}
			if kind == model.RouteTargetBridge {
				targetID, _ := strconv.Atoi(tag)
				outbound, err := renderBridgeOutbound(nil, front, targetID)
				if err != nil {
					skip(err.Error())
					continue
				}
				raw, _ := json.Marshal(outbound)
				v.Outbound, kind, tag = raw, model.RouteTargetOutbound, bridgeOutboundTag(targetID)
			}
			if kind == model.RouteTargetOutbound && len(v.Outbound) > 0 && !outboundTagExists(cfg.OutboundConfigs, tag) {
				cfg.OutboundConfigs = appendOutbound(cfg.OutboundConfigs, v.Outbound)
			}
			switch kind {
			case model.RouteTargetOutbound:
				if !outboundTagExists(cfg.OutboundConfigs, tag) {
					skip("outbound not found")
					continue
				}
				rule := maps.Clone(match)
				rule["outboundTag"] = tag
				added = append(added, rule)
			case model.RouteTargetBalancer:
				if !routingTagIsBalancer(routing, tag) {
					skip("balancer not found")
					continue
				}
				rule := maps.Clone(match)
				rule["balancerTag"] = tag
				added = append(added, rule)
			case model.RouteTargetInbound:
				target := local[tag]
				switch {
				case target == nil || tag == front.Tag:
					skip("inbound not found on this server")
					continue
				case !target.Enable || !active[tag]:
					skip("inbound is not running in Xray")
					continue
				case defaultOutbound == "":
					skip("the first outbound has no tag to fall back to")
					continue
				}
				added = append(added, inlinedInboundRules(rules, tag, v.Route, match)...)
				fallback := maps.Clone(match)
				fallback["outboundTag"] = defaultOutbound
				added = append(added, fallback)
			}
		}
	}
	if len(added) == 0 {
		return
	}
	routing["rules"] = append(added, rules...)
	encoded, err := json.Marshal(routing)
	if err != nil {
		logger.Warning("route variants: failed to rebuild routing section, skipping:", err)
		return
	}
	cfg.RouterConfig = json_util.RawMessage(encoded)
}

// appendOutbound adds one outbound object to the config's outbound array.
func appendOutbound(outbounds json_util.RawMessage, outbound json.RawMessage) json_util.RawMessage {
	var list []json.RawMessage
	if len(outbounds) > 0 && json.Unmarshal(outbounds, &list) != nil {
		return outbounds
	}
	encoded, err := json.Marshal(append(list, outbound))
	if err != nil {
		return outbounds
	}
	return json_util.RawMessage(encoded)
}

// inlinedInboundRules copies, in order, the rules that would see target's traffic, re-scoped to
// match onto the front's route; a rule's own vlessRoute still has to admit the route.
func inlinedInboundRules(rules []any, target string, route int, match map[string]any) []any {
	var out []any
	for _, raw := range rules {
		rule, ok := raw.(map[string]any)
		if !ok || !ruleSeesInbound(rule, target) {
			continue
		}
		if own, has := rule["vlessRoute"]; has && !portListContains(own, route) {
			continue
		}
		cp := maps.Clone(rule)
		delete(cp, "ruleTag")
		maps.Copy(cp, match)
		out = append(out, cp)
	}
	return out
}

func ruleSeesInbound(rule map[string]any, tag string) bool {
	switch tags := rule["inboundTag"].(type) {
	case nil:
		return true
	case string:
		return tags == tag
	case []any:
		if len(tags) == 0 {
			return true
		}
		return slices.ContainsFunc(tags, func(t any) bool { s, _ := t.(string); return s == tag })
	}
	return false
}

// portListContains reads Xray's PortList forms: a number, or "a,b-c" as a string.
func portListContains(value any, port int) bool {
	switch v := value.(type) {
	case float64:
		return int(v) == port
	case string:
		for part := range strings.SplitSeq(v, ",") {
			part = strings.TrimSpace(part)
			lo, hi, isRange := strings.Cut(part, "-")
			from, err := strconv.Atoi(strings.TrimSpace(lo))
			if err != nil {
				continue
			}
			to := from
			if isRange {
				if to, err = strconv.Atoi(strings.TrimSpace(hi)); err != nil {
					continue
				}
			}
			if port >= from && port <= to {
				return true
			}
		}
	}
	return false
}

func firstOutboundTag(outbounds json_util.RawMessage) string {
	var parsed []struct {
		Tag string `json:"tag"`
	}
	if json.Unmarshal(outbounds, &parsed) != nil || len(parsed) == 0 {
		return ""
	}
	return parsed[0].Tag
}
