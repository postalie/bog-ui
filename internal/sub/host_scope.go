package sub

import (
	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/logger"
)

// hostsForInbound loads one inbound's hosts once per request, including disabled
// rows, so tier selection can tell "no binding" from "bound but unusable".
func (s *SubService) hostsForInbound(inbound *model.Inbound) []*model.Host {
	if s.hostsLoaded != nil && s.hostsLoaded[inbound.Id] {
		return s.hostsByInbound[inbound.Id]
	}
	if s.hostsByInbound == nil {
		s.hostsByInbound = map[int][]*model.Host{}
	}
	if s.hostsLoaded == nil {
		s.hostsLoaded = map[int]bool{}
	}
	s.hostsLoaded[inbound.Id] = true
	var hosts []*model.Host
	if database.GetDB() == nil {
		return nil
	}
	if err := database.GetDB().Where("inbound_id = ?", inbound.Id).
		Order("sort_order asc, id asc").Find(&hosts).Error; err != nil {
		logger.Warning("SubService - hostsForInbound:", err)
		return nil
	}
	s.hostsByInbound[inbound.Id] = hosts
	return hosts
}

// selectHostEndpoints is the single tier decision: the per-client binding, else the
// caller's default host set.
func (s *SubService) selectHostEndpoints(inbound *model.Inbound, client model.Client, format string, baseEps []map[string]any) ([]map[string]any, bool) {
	if eps, bound := s.clientHostEndpoints(inbound, client, format, baseEps); bound {
		return eps, true
	}
	return baseEps, false
}

// selectHostVariants is selectHostEndpoints for hosts-first ordering. A selected
// tier that loses every host to disablement or format exclusion fails closed.
func (s *SubService) selectHostVariants(inbound *model.Inbound, client model.Client, format string) ([]subscriptionHostVariant, bool) {
	state, _ := s.clientHostBinding(inbound, client)
	switch state {
	case hostBindingClosed:
		return nil, true
	case hostBindingBound:
		return s.clientHostVariants(inbound, client, format)
	}
	variants := s.subscriptionHostVariants(inbound, format)
	return variants, len(variants) == 0
}
