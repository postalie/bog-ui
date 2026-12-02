package sub

import (
	"cmp"
	"errors"
	"net/url"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/logger"
	"github.com/mhsanaei/3x-ui/v3/internal/web/service"
)

type subPlaceholderData struct {
	SubID   string
	Context remarkContext
	HasCtx  bool
	Escape  bool
}

type renderedSubMetadata struct {
	Title          string
	SupportURL     string
	ProfileURL     string
	Announce       string
	UpdateInterval string
	// Headers are the member's squad headers, set after the panel's own.
	Headers []model.SquadHeader
}

func renderSubPlaceholders(value string, data subPlaceholderData) string {
	if value == "" || !strings.Contains(value, "{") {
		return value
	}

	ctx := data.Context
	if !data.HasCtx {
		ctx = remarkContext{
			client: model.Client{
				SubID: data.SubID,
			},
		}
	}
	if ctx.client.SubID == "" {
		ctx.client.SubID = data.SubID
	}
	return strings.TrimSpace(expandSubMetadataVars(value, ctx, data.Escape))
}

var subMetadataTokens = map[string]bool{
	"EMAIL":       true,
	"ID":          true,
	"SHORT_ID":    true,
	"TELEGRAM_ID": true,
	"SUB_ID":      true,
}

func expandSubMetadataVars(template string, ctx remarkContext, escape bool) string {
	return remarkVarRe.ReplaceAllStringFunc(template, func(match string) string {
		token := match[2 : len(match)-2]
		if !subMetadataTokens[token] {
			return match
		}
		value := remarkVarValue(token, ctx)
		if escape {
			return url.QueryEscape(value)
		}
		return value
	})
}

func subMetadataUsesPlaceholders(values ...string) bool {
	for _, value := range values {
		if strings.Contains(value, "{") {
			return true
		}
	}
	return false
}

func (a *SUBController) metadataForSubRequest(getSubReq func() *SubService, subID, builtinURL string) renderedSubMetadata {
	profileURL := ""
	switch a.subProfileMode {
	case service.SubProfileModeBuiltin:
		profileURL = builtinURL
	case service.SubProfileModeCustom:
		profileURL = strings.TrimSpace(a.subProfileUrl)
	}
	title, supportURL, announce, updateInterval := a.subTitle, a.subSupportUrl, a.subAnnounce, a.updateInterval
	var headers []model.SquadHeader
	if squad := loadSquadBySubID(subID); squad != nil {
		st := squad.Settings
		title = cmp.Or(st.Title, title)
		supportURL = cmp.Or(st.SupportURL, supportURL)
		profileURL = cmp.Or(st.ProfileURL, profileURL)
		announce = cmp.Or(st.Announce, announce)
		if st.UpdateHours > 0 {
			updateInterval = strconv.Itoa(st.UpdateHours)
		}
		headers = st.Headers
	}
	var context remarkContext
	var hasContext bool
	if subMetadataUsesPlaceholders(title, supportURL, profileURL, announce) {
		var err error
		subReq := getSubReq()
		context, hasContext, err = subReq.subscriptionTemplateContextBySubID(subID)
		if err != nil {
			logger.Warning("sub: load template contexts for subscription metadata:", err)
		}
	}
	// Disabled modes ignore the retained custom URL and never fall back to the request URL.
	profileURL = renderSubPlaceholders(profileURL, subPlaceholderData{SubID: subID, Context: context, HasCtx: hasContext, Escape: true})
	data := subPlaceholderData{SubID: subID, Context: context, HasCtx: hasContext}
	return renderedSubMetadata{
		Title:          renderSubPlaceholders(title, data),
		SupportURL:     renderSubPlaceholders(supportURL, subPlaceholderData{SubID: subID, Context: context, HasCtx: hasContext, Escape: true}),
		ProfileURL:     profileURL,
		Announce:       renderSubPlaceholders(announce, data),
		UpdateInterval: updateInterval,
		Headers:        headers,
	}
}

func (s *SubService) subscriptionTemplateContextBySubID(subID string) (remarkContext, bool, error) {
	if subID == "" {
		return remarkContext{}, false, nil
	}
	var rec model.ClientRecord
	err := database.GetDB().Where("sub_id = ?", subID).Order("id ASC").First(&rec).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return remarkContext{}, false, nil
	}
	if err != nil {
		return remarkContext{}, false, err
	}
	return remarkContext{client: *rec.ToClient()}, true, nil
}

// applySquadHeaders sets a squad's own response headers, replacing same-name panel headers.
func applySquadHeaders(c *gin.Context, headers []model.SquadHeader) {
	for _, h := range headers {
		c.Header(h.Name, h.Value)
	}
}
