package service

import (
	"encoding/json"

	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/util/common"
	"github.com/mhsanaei/3x-ui/v3/internal/util/link"
)

// squadHandoutProtocols are the outbound protocols a squad can give to clients: each dials a
// remote proxy server, unlike freedom, blackhole, dns or loopback.
var squadHandoutProtocols = map[string]bool{
	"vless": true, "vmess": true, "trojan": true, "shadowsocks": true, "hysteria": true,
	"wireguard": true, "socks": true, "http": true,
}

// TemplateOutbounds indexes the stored Xray template's outbounds by tag.
func (s *SettingService) TemplateOutbounds() (map[string]map[string]any, error) {
	template, err := s.GetXrayConfigTemplate()
	if err != nil {
		return nil, err
	}
	return outboundsByTag(template)
}

func outboundsByTag(template string) (map[string]map[string]any, error) {
	var config struct {
		Outbounds []map[string]any `json:"outbounds"`
	}
	if err := json.Unmarshal([]byte(UnwrapXrayTemplateConfig(template)), &config); err != nil {
		return nil, common.NewError("xray template config invalid:", err)
	}
	byTag := make(map[string]map[string]any, len(config.Outbounds))
	for _, ob := range config.Outbounds {
		if tag, _ := ob["tag"].(string); tag != "" {
			byTag[tag] = ob
		}
	}
	return byTag, nil
}

// CheckSquadOutbound says whether an outbound can be an external key of a squad in format.
func CheckSquadOutbound(ob map[string]any, tag, format string) error {
	if ob == nil {
		return common.NewErrorf("outbound %q not found", tag)
	}
	protocol, _ := ob["protocol"].(string)
	if !squadHandoutProtocols[protocol] {
		return common.NewErrorf("outbound %q (%s) is not a remote server, so clients cannot use it", tag, protocol)
	}
	if format == model.SquadFormatLinks {
		if !link.ShareLinkProtocols[protocol] {
			return common.NewErrorf("outbound %q (%s) has no share link form: use a JSON squad", tag, protocol)
		}
		if _, err := link.OutboundShareLink(ob, tag); err != nil {
			return common.NewErrorf("outbound %q: %v", tag, err)
		}
	}
	return nil
}

// checkSquadOutboundsKept refuses a template that drops or renames an outbound a squad
// hands out, which would break every subscription of that squad.
func checkSquadOutboundsKept(template string) error {
	byTag, err := outboundsByTag(template)
	if err != nil {
		return err
	}
	var squads []model.Squad
	if err := database.GetDB().Find(&squads).Error; err != nil {
		return err
	}
	for _, squad := range squads {
		for _, item := range squad.Items {
			if item.Type == model.SquadItemExternal && byTag[item.OutboundTag] == nil {
				return common.NewErrorf("outbound %q is handed out by squad %q: remove it from the squad first", item.OutboundTag, squad.Name)
			}
		}
	}
	return nil
}
