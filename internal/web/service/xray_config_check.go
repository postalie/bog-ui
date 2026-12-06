package service

import (
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/mhsanaei/3x-ui/v3/internal/tlspin"
	"github.com/mhsanaei/3x-ui/v3/internal/xray"
)

// ConfigProblem is one reason the core would not run a config as it stands.
type ConfigProblem struct {
	// Source is where the check failed: template, build, bind, tls, firewall or xray (its test run).
	Source string `json:"source" example:"bind"`
	// Code names the problem so the panel can explain it; Params fill that explanation.
	Code    string            `json:"code" example:"port_busy"`
	Params  map[string]string `json:"params,omitempty"`
	Message string            `json:"message" example:"inbound \"in-443-tcp\" cannot bind *:443 (tcp): another process holds it"`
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
		check := ConfigCheck{Problems: []ConfigProblem{{Source: "template", Code: "template_invalid", Message: err.Error()}}}
		if config, buildErr := s.buildXrayConfig(UnwrapXrayTemplateConfig(template)); buildErr == nil {
			check.Problems = append(check.Problems, checkCoreConfig(config, false)...)
		}
		return check
	}
	config, err := s.buildXrayConfig(prepared)
	if err != nil {
		return ConfigCheck{Problems: []ConfigProblem{{Source: "build", Code: "build_failed", Message: err.Error()}}}
	}
	return ConfigCheck{Problems: checkCoreConfig(config, true), Forceable: true}
}

func checkCoreConfig(config *xray.Config, coreTest bool) []ConfigProblem {
	var running *xray.Config
	if process := currentXrayProcess(); process != nil && process.IsRunning() {
		running = process.GetConfig()
	}
	conflicts := bindConflicts(config, running)
	conflicts = append(conflicts, unbindableSockets(config, running)...)
	problems := bindProblems(conflicts)
	for i := range config.InboundConfigs {
		ib := &config.InboundConfigs[i]
		problems = append(problems, tlsCertificateProblems(ib.Tag, ib.StreamSettings)...)
		problems = append(problems, firewallProblems(ib.Tag, ib.Port, configTransports(ib), configListen(ib.Listen))...)
	}
	// Without the binary there is nothing to ask; the panel reports that core state elsewhere.
	if _, err := os.Stat(xray.GetBinaryPath()); !coreTest || err != nil {
		return problems
	}
	if err := xray.CheckConfig(xray.GetBinaryPath(), config); err != nil {
		problems = append(problems, ConfigProblem{Source: "xray", Code: "core_rejected", Message: coreTestFailure(err)})
	}
	return problems
}

func bindProblems(conflicts []bindConflict) []ConfigProblem {
	problems := make([]ConfigProblem, 0, len(conflicts))
	for _, conflict := range conflicts {
		problem := ConfigProblem{Source: "bind", Message: conflict.String(), Params: map[string]string{
			"tag":     conflict.tagA,
			"port":    strconv.Itoa(conflict.port),
			"address": displayListen(conflict.listen),
		}}
		if conflict.refusal != "" {
			problem.Code = "port_busy"
		} else {
			problem.Code = "port_conflict"
			problem.Params["other"] = conflict.tagB
		}
		problems = append(problems, problem)
	}
	return problems
}

// tlsCertificateProblems flags a TLS inbound whose certificate does not cover the SNI it is
// set up for, or has expired: the core runs it, but every verifying client refuses it.
func tlsCertificateProblems(tag string, streamSettings []byte) []ConfigProblem {
	var stream struct {
		Security    string `json:"security"`
		TLSSettings struct {
			ServerName       string `json:"serverName"`
			RejectUnknownSNI bool   `json:"rejectUnknownSni"`
			Certificates     []struct {
				CertificateFile string          `json:"certificateFile"`
				Certificate     json.RawMessage `json:"certificate"`
				Usage           string          `json:"usage"`
			} `json:"certificates"`
		} `json:"tlsSettings"`
	}
	if json.Unmarshal(streamSettings, &stream) != nil || stream.Security != "tls" {
		return nil
	}
	var certs []*x509.Certificate
	managedLeaf := false
	for _, entry := range stream.TLSSettings.Certificates {
		if entry.Usage == "issue" {
			continue
		}
		if cert := loadLeafCertificate(entry.CertificateFile, entry.Certificate); cert != nil {
			certs = append(certs, cert)
			if managed, err := tlspin.ReadByPath(managedTLSRoot(), entry.CertificateFile); err == nil && managed.SHA256 == tlspin.LeafHash(cert) {
				managedLeaf = true
			}
		}
	}
	if len(certs) == 0 {
		return nil
	}
	var problems []ConfigProblem
	if sni := strings.TrimSpace(stream.TLSSettings.ServerName); sni != "" && (!managedLeaf || stream.TLSSettings.RejectUnknownSNI) {
		covered := false
		var names []string
		for _, cert := range certs {
			if cert.VerifyHostname(sni) == nil {
				covered = true
			}
			names = append(names, certificateNames(cert)...)
		}
		if !covered {
			problems = append(problems, ConfigProblem{
				Source:  "tls",
				Code:    "sni_mismatch",
				Params:  map[string]string{"tag": tag, "sni": sni, "names": strings.Join(names, ", ")},
				Message: "inbound \"" + tag + "\": SNI " + sni + " is not covered by its certificate (" + strings.Join(names, ", ") + ")",
			})
		}
	}
	expired := true
	var latest time.Time
	for _, cert := range certs {
		if time.Now().Before(cert.NotAfter) {
			expired = false
		}
		if cert.NotAfter.After(latest) {
			latest = cert.NotAfter
		}
	}
	if expired {
		date := latest.Format("2006-01-02")
		problems = append(problems, ConfigProblem{
			Source:  "tls",
			Code:    "cert_expired",
			Params:  map[string]string{"tag": tag, "date": date},
			Message: "inbound \"" + tag + "\": certificate expired on " + date,
		})
	}
	return problems
}

// loadLeafCertificate reads the first certificate of a file or of inline PEM lines.
func loadLeafCertificate(file string, inline json.RawMessage) *x509.Certificate {
	var data []byte
	if file != "" {
		data, _ = os.ReadFile(file)
	} else if len(inline) > 0 {
		var lines []string
		if json.Unmarshal(inline, &lines) == nil {
			data = []byte(strings.Join(lines, "\n"))
		} else {
			var single string
			if json.Unmarshal(inline, &single) == nil {
				data = []byte(single)
			}
		}
	}
	for len(data) > 0 {
		var block *pem.Block
		block, data = pem.Decode(data)
		if block == nil {
			return nil
		}
		if block.Type == "CERTIFICATE" {
			cert, err := x509.ParseCertificate(block.Bytes)
			if err != nil {
				return nil
			}
			return cert
		}
	}
	return nil
}

func certificateNames(cert *x509.Certificate) []string {
	if len(cert.DNSNames) > 0 {
		return cert.DNSNames
	}
	if cert.Subject.CommonName != "" {
		return []string{cert.Subject.CommonName}
	}
	return nil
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
