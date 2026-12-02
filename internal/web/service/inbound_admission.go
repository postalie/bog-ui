package service

import (
	"encoding/json"
	"fmt"

	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/xray"
)

// admitLocalInbound refuses an enabled local inbound the core cannot load or bind, before
// it is stored: kept anyway it reads as live while nothing ever listens on its port.
// ForceApply skips it, for an operator told it may take the core down.
func (s *InboundService) admitLocalInbound(runtimeInbound *model.Inbound) error {
	if s.FromNodeSync || s.ForceApply || runtimeInbound == nil || runtimeInbound.NodeID != nil ||
		servedOutsideXray(runtimeInbound.Protocol) {
		return nil
	}
	config := runtimeInbound.GenXrayInboundConfig()
	body, err := json.Marshal(config)
	if err != nil {
		return err
	}
	var problems []ConfigProblem
	if err := xray.CheckAddInbound(body); err != nil {
		problems = append(problems, ConfigProblem{
			Source:  "xray",
			Code:    "core_rejected",
			Message: fmt.Sprintf("xray cannot load inbound %q: %v", runtimeInbound.Tag, err),
		})
	}
	// Sockets the running core already serves are its own; only new ones are probed.
	var running *xray.Config
	if process := currentXrayProcess(); process != nil && process.IsRunning() {
		running = process.GetConfig()
	}
	candidate := &xray.Config{InboundConfigs: []xray.InboundConfig{*config}}
	problems = append(problems, bindProblems(unbindableSockets(candidate, running))...)
	problems = append(problems, tlsCertificateProblems(config.Tag, config.StreamSettings)...)
	if len(problems) > 0 {
		return &ConfigProblemsError{Problems: problems, Forceable: true}
	}
	return nil
}
