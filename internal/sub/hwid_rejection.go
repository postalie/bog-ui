package sub

import (
	"encoding/base64"
	"net/http"
	"strings"

	"github.com/goccy/go-json"

	"github.com/gin-gonic/gin"

	"github.com/mhsanaei/3x-ui/v3/internal/web/service"
)

type hwidResponseFormat int

const (
	hwidLinks hwidResponseFormat = iota
	hwidJSON
	hwidJSONArray
	hwidClash
)

// Parseable configs let subscription apps replace saved nodes. Text lines never reuse
// subscriber credentials or fall back to a direct connection; links are the admin's own.
func (a *SUBController) writeHwidRejection(c *gin.Context, result service.HwidGateResult, format hwidResponseFormat) {
	enabled, err := a.settingService.GetSubHwidRejectWithConfig()
	if err != nil {
		writeSubError(c, err)
		return
	}
	if !enabled {
		applyHwidHeaders(c, result)
		c.Status(http.StatusNotFound)
		return
	}
	limitTmpl, blockedTmpl, requiredTmpl, err := a.settingService.GetSubDeviceRejectedTemplates()
	if err != nil {
		writeSubError(c, err)
		return
	}
	template, fallback, key := limitTmpl, "Device limit reached", "deviceLimit"
	switch {
	case result.Blocked:
		template, fallback, key = blockedTmpl, "Device blocked", "deviceBlocked"
	case result.NotSupported:
		template, fallback, key = requiredTmpl, "HWID required", "hwidRequired"
	}
	squad := loadSquadBySubID(c.Param("subid"))
	if squad != nil && squad.Settings.StatusTemplates[key] != "" {
		template = squad.Settings.StatusTemplates[key]
	}
	configs := parseStatusConfigs(template, a.subService.statusContext(c.Param("subid")), fallback)
	if len(configs) == 0 {
		configs = []statusConfig{{remark: fallback}}
	}
	contentType := "text/plain; charset=utf-8"
	var body string
	switch format {
	case hwidJSON, hwidJSONArray:
		contentType = "application/json; charset=utf-8"
		rendered := a.subJsonService.statusConfigs(configs, true, fallback)
		var raw []byte
		if len(rendered) == 1 && format == hwidJSON && !a.jsonAlwaysArray {
			raw, err = json.MarshalIndent(rendered[0], "", "  ")
		} else {
			raw, err = json.MarshalIndent(rendered, "", "  ")
		}
		if err != nil {
			writeSubError(c, err)
			return
		}
		body = string(raw)
	case hwidClash:
		contentType = "application/yaml; charset=utf-8"
		config := newClashConfig(a.subClashService.statusProxies(configs, true, fallback), false)
		yaml, err := marshalClashYAML(config)
		if err != nil {
			writeSubError(c, err)
			return
		}
		body = string(yaml)
	default:
		body = strings.Join(statusLinks(configs, true), "\n") + "\n"
		if a.subEncrypt {
			body = base64.StdEncoding.EncodeToString([]byte(body))
		}
	}
	remark := configs[0].remark
	c.Header("Profile-Update-Interval", a.updateInterval)
	if squad != nil {
		applySquadHeaders(c, squad.Settings.Headers)
	}
	// Rejection headers can make apps discard a successful replacement response.
	applyHwidHeaders(c, service.HwidGateResult{Active: result.Active})
	c.Header("Announce", "base64:"+base64.StdEncoding.EncodeToString([]byte(remark)))
	c.Header("Content-Type", contentType)
	if c.Request.Method == http.MethodHead {
		c.Status(http.StatusOK)
		return
	}
	c.Data(http.StatusOK, contentType, []byte(body))
}
