package service

import (
	"encoding/json"
	"fmt"
	"os"

	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/xray"
)

// admitLocalInbound checks an enabled local inbound before it is stored: the core loads it, its
// port is free and open, its certificate fits, the running config with it passes the core's test
// run and a test client gets generate_204 through it. replacedTag is the tag an edited inbound
// runs under; ForceApply skips all.
func (s *InboundService) admitLocalInbound(runtimeInbound *model.Inbound, replacedTag string) error {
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
	problems = append(problems, firewallProblems(config.Tag, config.Port, configTransports(config), configListen(config.Listen))...)
	if len(problems) == 0 && running != nil {
		if problem, failed := testRunningConfigWith(running, config, replacedTag); failed {
			problems = append(problems, problem)
		}
	}
	if len(problems) == 0 {
		if problem, failed := probeInbound(runtimeInbound, config); failed {
			problems = append(problems, problem)
		}
	}
	if len(problems) > 0 {
		return &ConfigProblemsError{Problems: problems, Forceable: true}
	}
	return nil
}

// testRunningConfigWith runs the core's test over the config it runs now with this inbound in
// place of its previous version, so a save never hands the core a config it cannot start.
func testRunningConfigWith(running *xray.Config, inbound *xray.InboundConfig, replacedTag string) (ConfigProblem, bool) {
	if _, err := os.Stat(xray.GetBinaryPath()); err != nil {
		return ConfigProblem{}, false
	}
	candidate := *running
	candidate.InboundConfigs = make([]xray.InboundConfig, 0, len(running.InboundConfigs)+1)
	for _, existing := range running.InboundConfigs {
		if existing.Tag == inbound.Tag || (replacedTag != "" && existing.Tag == replacedTag) {
			continue
		}
		candidate.InboundConfigs = append(candidate.InboundConfigs, existing)
	}
	candidate.InboundConfigs = append(candidate.InboundConfigs, *inbound)
	if err := xray.CheckConfig(xray.GetBinaryPath(), &candidate); err != nil {
		return ConfigProblem{Source: "xray", Code: "core_rejected", Message: coreTestFailure(err)}, true
	}
	return ConfigProblem{}, false
}
