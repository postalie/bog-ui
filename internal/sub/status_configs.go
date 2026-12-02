package sub

import (
	"maps"
	"regexp"
	"strings"

	"github.com/goccy/go-json"

	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/util/json_util"
)

// statusConfig is one line of a subscription status template: a share link served as a
// working config, or plain text served as a non-working node named after it.
type statusConfig struct {
	link   string
	remark string
}

// A link name may contain spaces, so only the scheme decides; plain text never has "://" up front.
var statusShareLinkRe = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9+.-]*://\S`)

// parseStatusConfigs expands {{VARS}} in every non-empty line; a link keeps its body and
// only its name is expanded, so the variables cannot break the URL.
func parseStatusConfigs(template string, ctx remarkContext, fallback string) []statusConfig {
	var out []statusConfig
	for line := range strings.SplitSeq(template, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if statusShareLinkRe.MatchString(line) {
			name := strings.TrimSpace(expandRemarkVars(linkDisplayName(line), ctx))
			if name == "" {
				name = fallback
			}
			out = append(out, statusConfig{link: applyRemarkToLink(line, name), remark: name})
			continue
		}
		if remark := strings.TrimSpace(expandRemarkVars(line, ctx)); remark != "" {
			out = append(out, statusConfig{remark: remark})
		}
	}
	return out
}

// statusContext fills {{VARS}} for a request that stops before the keys are resolved.
func (s *SubService) statusContext(subId string) remarkContext {
	var emails []string
	database.GetDB().Model(&model.ClientRecord{}).Where("sub_id = ?", subId).Order("email").Pluck("email", &emails)
	traffic, _ := s.AggregateTrafficByEmails(emails)
	ctx := remarkContext{client: model.Client{SubID: subId}, stats: traffic}
	if len(emails) > 0 {
		ctx.client.Email = emails[0]
	}
	return ctx
}

func statusLinks(configs []statusConfig, blocked bool) []string {
	out := make([]string, 0, len(configs))
	for _, c := range configs {
		if c.link != "" {
			out = append(out, c.link)
		} else {
			out = append(out, statusNode{remark: c.remark, blocked: blocked}.link())
		}
	}
	return out
}

// statusConfigs renders status configs for the JSON format; a link Xray cannot parse is
// skipped, and an empty result falls back to one non-working node.
func (s *SubJsonService) statusConfigs(configs []statusConfig, blocked bool, fallback string) []json_util.RawMessage {
	out := make([]json_util.RawMessage, 0, len(configs))
	for _, c := range configs {
		if c.link == "" {
			out = append(out, s.genStatusNodeConfig(statusNode{remark: c.remark, blocked: blocked}))
			continue
		}
		outbound := parsedExternalOutbound(c.link)
		if outbound == nil {
			continue
		}
		config := maps.Clone(s.bakedTemplate())
		config["remarks"] = c.remark
		config["outbounds"] = append([]json_util.RawMessage{outbound}, s.defaultOutbounds...)
		if raw, err := json.Marshal(config); err == nil {
			out = append(out, raw)
		}
	}
	if len(out) == 0 {
		out = append(out, s.genStatusNodeConfig(statusNode{remark: fallback, blocked: blocked}))
	}
	return out
}

// statusProxies is statusConfigs for Clash/Mihomo.
func (s *SubClashService) statusProxies(configs []statusConfig, blocked bool, fallback string) []map[string]any {
	out := make([]map[string]any, 0, len(configs))
	for _, c := range configs {
		if c.link == "" {
			out = append(out, statusNode{remark: c.remark, blocked: blocked}.clashProxy())
		} else if proxy := s.clashProxyFromExternal(c.link, c.remark); proxy != nil {
			out = append(out, proxy)
		}
	}
	if len(out) == 0 {
		out = append(out, statusNode{remark: fallback, blocked: blocked}.clashProxy())
	}
	return out
}
