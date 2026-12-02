package service

import (
	"errors"
	"os"
	"strings"

	"github.com/mhsanaei/3x-ui/v3/internal/xray"
)

// ConfigProblem is one reason the core would not run a config as it stands.
type ConfigProblem struct {
	// Source is where the check failed: template, build, bind or xray (the core's test run).
	Source  string `json:"source" example:"bind"`
	Message string `json:"message" example:"inbound \"in-443-tcp\" cannot bind *:443 (tcp): another process holds it"`
}

// ConfigCheck lists everything that would stop the core from running a config.
type ConfigCheck struct {
	Problems []ConfigProblem `json:"problems"`
	// Forceable is false when a problem stops the panel from storing the config at all.
	Forceable bool `json:"forceable" example:"true"`
}

// ConfigProblemsError refuses an apply the check found problems in; the caller may force it.
type ConfigProblemsError struct {
	Problems  []ConfigProblem
	Forceable bool
}

func (e *ConfigProblemsError) Error() string {
	messages := make([]string, 0, len(e.Problems))
	for _, problem := range e.Problems {
		messages = append(messages, problem.Message)
	}
	return strings.Join(messages, "; ")
}

// AsConfigCheck extracts the check an apply was refused over, if that is why it failed.
func AsConfigCheck(err error) (ConfigCheck, bool) {
	var problemsErr *ConfigProblemsError
	if errors.As(err, &problemsErr) {
		return ConfigCheck{Problems: problemsErr.Problems, Forceable: problemsErr.Forceable}, true
	}
	return ConfigCheck{}, false
}

// CheckXrayTemplate tries the full config a template yields as the core will. What the panel
// cannot store or assemble is not forceable; its sockets are still probed to name everything.
func (s *XrayService) CheckXrayTemplate(template string) ConfigCheck {
	prepared, err := (&XraySettingService{}).PrepareXraySetting(template)
	if err != nil {
		check := ConfigCheck{Problems: []ConfigProblem{{Source: "template", Message: err.Error()}}}
		if config, buildErr := s.buildXrayConfig(UnwrapXrayTemplateConfig(template)); buildErr == nil {
			check.Problems = append(check.Problems, checkCoreConfig(config, false)...)
		}
		return check
	}
	config, err := s.buildXrayConfig(prepared)
	if err != nil {
		return ConfigCheck{Problems: []ConfigProblem{{Source: "build", Message: err.Error()}}}
	}
	return ConfigCheck{Problems: checkCoreConfig(config, true), Forceable: true}
}

func checkCoreConfig(config *xray.Config, coreTest bool) []ConfigProblem {
	var running *xray.Config
	if process := currentXrayProcess(); process != nil && process.IsRunning() {
		running = process.GetConfig()
	}
	var problems []ConfigProblem
	conflicts := bindConflicts(config, running)
	conflicts = append(conflicts, unbindableSockets(config, running)...)
	for _, conflict := range conflicts {
		problems = append(problems, ConfigProblem{Source: "bind", Message: conflict.String()})
	}
	// Without the binary there is nothing to ask; the panel reports that core state elsewhere.
	if _, err := os.Stat(xray.GetBinaryPath()); !coreTest || err != nil {
		return problems
	}
	if err := xray.CheckConfig(xray.GetBinaryPath(), config); err != nil {
		problems = append(problems, ConfigProblem{Source: "xray", Message: coreTestFailure(err)})
	}
	return problems
}

// coreTestFailure keeps what the core's test run says is wrong, without its banner and log lines.
func coreTestFailure(err error) string {
	var kept []string
	for _, line := range strings.Split(err.Error(), "\n") {
		line = strings.TrimSpace(line)
		if _, rest, found := strings.Cut(line, "Failed to start: "); found {
			line = rest
		}
		if line == "" || strings.HasPrefix(line, "exit status") || strings.HasPrefix(line, "Xray ") ||
			strings.HasPrefix(line, "A unified platform") || strings.Contains(line, "[Info]") ||
			strings.Contains(line, "[Debug]") {
			continue
		}
		kept = append(kept, strings.ReplaceAll(line, " > ", "\n  > "))
	}
	if len(kept) == 0 {
		return err.Error()
	}
	return strings.Join(kept, "\n")
}
