package sub

import (
	"github.com/mhsanaei/3x-ui/v3/internal/util/json_util"
	"github.com/mhsanaei/3x-ui/v3/internal/web/service"
)

// PreviewDoc is one JSON config a subscription returns, with the squad slot it came from.
type PreviewDoc struct {
	Slot   string
	Config json_util.RawMessage
}

// PreviewJson renders a subscriber's JSON configs the way the subscription server would, so
// the panel can show what a squad member actually receives.
func PreviewJson(settings *service.SettingService, subId, host string) ([]PreviewDoc, error) {
	values := make([]string, 7)
	for i, get := range []func() (string, error){
		settings.GetRemarkTemplate, settings.GetSubJsonMux, settings.GetSubJsonRules,
		settings.GetSubJsonFinalMask, settings.GetSubJsonRoutingRules, settings.GetSubJsonObservatory,
		settings.GetSubJsonDns,
	} {
		value, err := get()
		if err != nil {
			return nil, err
		}
		values[i] = value
	}
	svc := NewSubJsonService(values[1], values[2], values[3], values[4], NewSubService(values[0]))
	svc.SetObservatoryConfig(values[5])
	svc.SetDnsConfig(values[6])
	main, slots, err := svc.forSubscriber(subId)
	if err != nil {
		return nil, err
	}
	configs, configSlots, _, err := main.buildJsonDocs(subId, host, slots)
	if err != nil {
		return nil, err
	}
	docs := make([]PreviewDoc, len(configs))
	for i := range configs {
		docs[i] = PreviewDoc{Slot: configSlots[i], Config: configs[i]}
	}
	return docs, nil
}
