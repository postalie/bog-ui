package sub

import (
	"encoding/json"
	"maps"

	"github.com/mhsanaei/3x-ui/v3/internal/logger"
	"github.com/mhsanaei/3x-ui/v3/internal/web/service"
	"github.com/mhsanaei/3x-ui/v3/internal/xray/dnsconf"
)

// The subJsonDns setting holds either a full xray dns block or a bare array of
// servers; dnsconf validates it against the parser the client runs.

// SetDnsConfig overrides the dns block of every emitted document; an unusable
// value is logged and ignored so a typo cannot take subscriptions down.
func (s *SubJsonService) SetDnsConfig(raw string) {
	block, err := dnsconf.Parse(raw)
	if err != nil {
		logger.Warningf("subJsonDns: %v; keeping the template DNS", err)
		return
	}
	s.dnsBlock = block
}

// ClientTemplate is the panel-wide client JSON template (routing profile and DNS override
// applied) that a squad's own template starts from.
func ClientTemplate(settings *service.SettingService) ([]byte, error) {
	rules, err := settings.GetSubJsonRules()
	if err != nil {
		return nil, err
	}
	routing, err := settings.GetSubJsonRoutingRules()
	if err != nil {
		return nil, err
	}
	dns, err := settings.GetSubJsonDns()
	if err != nil {
		return nil, err
	}
	svc := NewSubJsonService("", rules, "", routing, nil)
	svc.SetDnsConfig(dns)
	template := maps.Clone(svc.bakedTemplate())
	delete(template, "remarks")
	return json.MarshalIndent(template, "", "  ")
}
