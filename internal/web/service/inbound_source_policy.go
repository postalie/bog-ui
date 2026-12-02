package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/util/sourcepolicy"
	"github.com/mhsanaei/3x-ui/v3/internal/xray"
)

func hasInboundSourcePolicy(inbound *model.Inbound) bool {
	return inbound.SourceAccessPolicy != nil && *inbound.SourceAccessPolicy != ""
}

func (s *InboundService) applyInboundSourcePolicy(inbound *model.Inbound, previousTag string) error {
	xrayService := XrayService{}
	if !xrayService.IsXrayRunning() {
		xrayService.SetToNeedReconcile()
		return nil
	}
	if err := xrayService.RestartXrayFrom(true, XrayOriginConfigChange); err != nil {
		previous := *inbound
		previous.Tag = previousTag
		rt, push, _, planErr := s.nodePushPlan(&previous)
		var stopErr error
		if planErr == nil && push {
			stopErr = rt.DelInbound(context.Background(), &previous)
		}
		return fmt.Errorf("source policy saved but could not be applied: %w", errors.Join(err, planErr, stopErr))
	}
	return nil
}

func validateSourcePolicyDatasets(raw string) error {
	datasets, err := sourcepolicy.ParseDatasets(raw)
	if err != nil {
		return err
	}
	var inbounds []model.Inbound
	if err := database.GetDB().Select("tag", "source_access_policy").Where("source_access_policy <> ?", "").Find(&inbounds).Error; err != nil {
		return err
	}
	for _, inbound := range inbounds {
		if inbound.SourceAccessPolicy != nil {
			if _, err := sourcepolicy.FromJSON(inbound.Tag, *inbound.SourceAccessPolicy, datasets); err != nil {
				return err
			}
		}
	}
	return nil
}

func validateInboundSourcePolicy(inbound *model.Inbound) error {
	if inbound.SourceAccessPolicy == nil || *inbound.SourceAccessPolicy == "" {
		return nil
	}
	if inbound.Protocol == model.MTProto || inbound.Protocol == model.AmneziaWG || inbound.Protocol == model.TUIC {
		return fmt.Errorf("source ACL currently applies to native Xray inbounds only")
	}
	settings := SettingService{}
	raw, err := settings.getString("asnNetworks")
	if err != nil {
		return err
	}
	datasets, err := sourcepolicy.ParseDatasets(raw)
	if err != nil {
		return err
	}
	_, err = sourcepolicy.FromJSON(inbound.Tag, *inbound.SourceAccessPolicy, datasets)
	return err
}

func applyInboundSourcePolicies(config *xray.Config, inbounds []*model.Inbound) error {
	settings := SettingService{}
	raw, err := settings.getString("asnNetworks")
	if err != nil {
		return err
	}
	datasets, err := sourcepolicy.ParseDatasets(raw)
	if err != nil {
		return err
	}
	active := map[string]bool{}
	for _, inbound := range config.InboundConfigs {
		active[inbound.Tag] = true
	}
	var rules []map[string]any
	for _, inbound := range inbounds {
		if !active[inbound.Tag] || inbound.SourceAccessPolicy == nil {
			continue
		}
		compiled, err := sourcepolicy.FromJSON(inbound.Tag, *inbound.SourceAccessPolicy, datasets)
		if err != nil {
			return fmt.Errorf("inbound %s: %w", inbound.Tag, err)
		}
		rules = append(rules, compiled...)
	}
	if len(rules) == 0 {
		return nil
	}
	var outbounds []map[string]any
	if err := json.Unmarshal(config.OutboundConfigs, &outbounds); err != nil {
		return err
	}
	for _, outbound := range outbounds {
		if outbound["tag"] == sourcepolicy.BlockTag {
			return fmt.Errorf("outbound tag %s is reserved for source ACL", sourcepolicy.BlockTag)
		}
	}
	outbounds = append(outbounds, map[string]any{"tag": sourcepolicy.BlockTag, "protocol": "blackhole"})
	encoded, err := json.Marshal(outbounds)
	if err != nil {
		return err
	}
	config.OutboundConfigs = encoded
	routing := map[string]any{}
	if len(config.RouterConfig) > 0 {
		if err := json.Unmarshal(config.RouterConfig, &routing); err != nil {
			return err
		}
	}
	existing, ok := routing["rules"].([]any)
	if routing["rules"] != nil && !ok {
		return fmt.Errorf("routing.rules must be an array")
	}
	combined := make([]any, 0, len(rules)+len(existing))
	for _, rule := range rules {
		combined = append(combined, rule)
	}
	routing["rules"] = append(combined, existing...)
	encoded, err = json.Marshal(routing)
	config.RouterConfig = encoded
	return err
}
