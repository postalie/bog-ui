package service

import (
	"crypto/x509"
	"encoding/json"
	"slices"
	"sync"
	"time"

	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/logger"
)

// HealthIssue is a slow-burning fault on this panel that Pulse lists under "Requires attention":
// a TLS certificate that expires soon or has expired, or a watched REALITY target that is down.
type HealthIssue struct {
	// Kind is certExpiring, certExpired or realityDown.
	Kind string `json:"kind" example:"certExpiring"`
	// Name is the inbound's remark (or tag), or "panel" / "sub" for the panel's own certificates.
	Name string `json:"name" example:"VLESS-443"`
	// InboundId points Pulse at the inbound to fix; 0 for the panel's own certificates.
	InboundId int    `json:"inboundId,omitempty" example:"3"`
	Days      int    `json:"days,omitempty" example:"9"`
	Target    string `json:"target,omitempty" example:"www.example.com:443"`
	Detail    string `json:"detail,omitempty" example:"TLS handshake failed: EOF"`
}

const (
	healthCheckTTL   = 5 * time.Minute
	certWarningAhead = 14 * 24 * time.Hour
)

// certWarnWindow is how long before expiry a certificate needs attention: renewal clients act at a
// third of the lifetime left, so a short-lived auto-renewed cert warns only once that is missed.
func certWarnWindow(notBefore, notAfter time.Time) time.Duration {
	if third := notAfter.Sub(notBefore) / 3; third > 0 && third < certWarningAhead {
		return third
	}
	return certWarningAhead
}

// healthIssues keeps the last reading between status ticks: it reads certificate files and
// the REALITY watch, which the 2-second ticker should not repeat.
var healthIssues struct {
	sync.Mutex
	issues     []HealthIssue
	at         time.Time
	refreshing bool
}

// HealthIssues returns the last reading at once and refreshes it in the background when stale.
func HealthIssues() []HealthIssue {
	healthIssues.Lock()
	defer healthIssues.Unlock()
	if time.Since(healthIssues.at) >= healthCheckTTL && !healthIssues.refreshing {
		healthIssues.refreshing = true
		go func() {
			issues := collectHealthIssues(time.Now())
			healthIssues.Lock()
			healthIssues.issues, healthIssues.at, healthIssues.refreshing = issues, time.Now(), false
			healthIssues.Unlock()
		}()
	}
	return slices.Clone(healthIssues.issues)
}

func collectHealthIssues(now time.Time) []HealthIssue {
	var issues []HealthIssue
	addCert := func(name string, inboundId int, cert *x509.Certificate) {
		if cert == nil {
			return
		}
		left := cert.NotAfter.Sub(now)
		switch {
		case left <= 0:
			issues = append(issues, HealthIssue{Kind: "certExpired", Name: name, InboundId: inboundId})
		case left <= certWarnWindow(cert.NotBefore, cert.NotAfter):
			days := int(left.Hours()/24) + 1
			issues = append(issues, HealthIssue{Kind: "certExpiring", Name: name, InboundId: inboundId, Days: days})
		}
	}

	settings := &SettingService{}
	if file, err := settings.GetCertFile(); err == nil && file != "" {
		addCert("panel", 0, latestCertificate([]*x509.Certificate{loadLeafCertificate(file, nil)}))
	}
	if subEnable, _ := settings.GetSubEnable(); subEnable {
		if file, err := settings.GetSubCertFile(); err == nil && file != "" {
			addCert("sub", 0, latestCertificate([]*x509.Certificate{loadLeafCertificate(file, nil)}))
		}
	}

	// Node inbounds keep their certificates on the node; only this server's files can be read.
	var inbounds []model.Inbound
	if err := database.GetDB().
		Select("id", "remark", "tag", "stream_settings").
		Where("enable = ? AND node_id IS NULL", true).
		Order("id").
		Find(&inbounds).Error; err != nil {
		logger.Warning("health check: list inbounds failed:", err)
	}
	for _, ib := range inbounds {
		var stream struct {
			Security    string `json:"security"`
			TLSSettings struct {
				Certificates []struct {
					CertificateFile string          `json:"certificateFile"`
					Certificate     json.RawMessage `json:"certificate"`
					Usage           string          `json:"usage"`
				} `json:"certificates"`
			} `json:"tlsSettings"`
		}
		if json.Unmarshal([]byte(ib.StreamSettings), &stream) != nil || stream.Security != "tls" {
			continue
		}
		// The core serves whichever certificate fits, so the inbound is fine while one is valid.
		var certs []*x509.Certificate
		for _, entry := range stream.TLSSettings.Certificates {
			if entry.Usage != "issue" {
				certs = append(certs, loadLeafCertificate(entry.CertificateFile, entry.Certificate))
			}
		}
		addCert(inboundDisplayName(ib), ib.Id, latestCertificate(certs))
	}

	names := make(map[int]string, len(inbounds))
	for _, ib := range inbounds {
		names[ib.Id] = inboundDisplayName(ib)
	}
	for _, status := range (&RealityWatchService{}).List() {
		if status.CheckedAt == 0 || status.Ok || status.Fails < realityWatchFailLimit {
			continue
		}
		name, ok := names[status.InboundId]
		if !ok {
			continue
		}
		issues = append(issues, HealthIssue{
			Kind: "realityDown", Name: name, InboundId: status.InboundId,
			Target: status.Target, Detail: status.Reason,
		})
	}
	return issues
}

func latestCertificate(certs []*x509.Certificate) *x509.Certificate {
	var latest *x509.Certificate
	for _, cert := range certs {
		if cert != nil && (latest == nil || cert.NotAfter.After(latest.NotAfter)) {
			latest = cert
		}
	}
	return latest
}

func inboundDisplayName(ib model.Inbound) string {
	if ib.Remark != "" {
		return ib.Remark
	}
	return ib.Tag
}
