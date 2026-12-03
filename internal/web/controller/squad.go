package controller

import (
	"fmt"
	"strconv"

	"github.com/gin-gonic/gin"

	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/sub"
	"github.com/mhsanaei/3x-ui/v3/internal/web/service"
)

// SquadController manages squads: the keys and client-side balancers a client inherits.
type SquadController struct {
	squadService   service.SquadService
	inboundService service.InboundService
	xrayService    service.XrayService
}

// SquadBody is the editable part of a squad.
type SquadBody struct {
	Name      string            `json:"name" example:"premium"`
	SubFormat string            `json:"subFormat" example:"json"`
	Items     []model.SquadItem `json:"items"`
	// Settings left out of an update keep the stored ones, so a keys-only call cannot wipe them.
	Settings *model.SquadSettings `json:"settings,omitempty"`
}

// SquadAssignBody moves clients into a squad; squadId 0 releases them to hand-picked keys.
type SquadAssignBody struct {
	SquadId int      `json:"squadId" example:"1"`
	Emails  []string `json:"emails" example:"[\"alice\"]"`
}

func NewSquadController(g *gin.RouterGroup) *SquadController {
	a := &SquadController{}
	g = g.Group("/squads")
	g.GET("", a.list)
	g.GET("/clientTemplate", a.clientTemplate)
	g.GET("/:id", a.get)
	g.GET("/:id/preview", a.preview)
	g.POST("", a.create)
	g.POST("/assign", a.assign)
	g.POST("/:id", a.update)
	g.POST("/:id/del", a.del)
	return a
}

func squadID(c *gin.Context) (int, bool) {
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil || id < 1 {
		jsonMsg(c, I18nWeb(c, "somethingWentWrong"), fmt.Errorf("invalid squad id %q", c.Param("id")))
		return 0, false
	}
	return id, true
}

// clientTemplate returns the panel-wide client JSON template a squad's own template starts from.
func (a *SquadController) clientTemplate(c *gin.Context) {
	template, err := sub.ClientTemplate(&service.SettingService{})
	if err != nil {
		jsonMsg(c, I18nWeb(c, "somethingWentWrong"), err)
		return
	}
	jsonObj(c, string(template), nil)
}

func (a *SquadController) list(c *gin.Context) {
	squads, err := a.squadService.List()
	if err != nil {
		jsonMsg(c, I18nWeb(c, "somethingWentWrong"), err)
		return
	}
	jsonObj(c, squads, nil)
}

func (a *SquadController) get(c *gin.Context) {
	id, ok := squadID(c)
	if !ok {
		return
	}
	squad, err := a.squadService.Get(id)
	if err != nil {
		jsonMsg(c, I18nWeb(c, "somethingWentWrong"), err)
		return
	}
	jsonObj(c, squad, nil)
}

// SquadPreview is what one member of a squad receives from its JSON subscription.
type SquadPreview struct {
	Email   string               `json:"email" example:"alice"`
	Members []string             `json:"members" example:"[\"alice\",\"bob\"]"`
	Configs []SquadPreviewConfig `json:"configs"`
}

// SquadPreviewConfig is one config and its slot: a SlotRef, "own", "status" or "".
type SquadPreviewConfig struct {
	Slot   string `json:"slot" example:"key:3"`
	Config any    `json:"config"`
}

const squadPreviewMembers = 200

// preview renders a member's JSON subscription from the squad as saved; email picks the member.
func (a *SquadController) preview(c *gin.Context) {
	id, ok := squadID(c)
	if !ok {
		return
	}
	members, err := a.squadService.Members(id, squadPreviewMembers)
	if err != nil {
		jsonMsg(c, I18nWeb(c, "somethingWentWrong"), err)
		return
	}
	result := SquadPreview{Members: make([]string, 0, len(members)), Configs: []SquadPreviewConfig{}}
	selected := -1
	for i, member := range members {
		result.Members = append(result.Members, member.Email)
		if member.Email == c.Query("email") {
			selected = i
		}
	}
	if selected < 0 && len(members) > 0 {
		selected = 0
	}
	if selected < 0 || members[selected].SubId == "" {
		if selected >= 0 {
			result.Email = members[selected].Email
		}
		jsonObj(c, result, nil)
		return
	}
	result.Email = members[selected].Email
	// The host links fall back to, resolved the way the subscription server does behind a proxy.
	docs, err := sub.PreviewJson(&service.SettingService{}, members[selected].SubId, resolveHost(c))
	if err != nil {
		jsonMsg(c, I18nWeb(c, "somethingWentWrong"), err)
		return
	}
	for _, doc := range docs {
		result.Configs = append(result.Configs, SquadPreviewConfig{Slot: doc.Slot, Config: doc.Config})
	}
	jsonObj(c, result, nil)
}

func (a *SquadController) create(c *gin.Context) {
	var body SquadBody
	if err := c.ShouldBindJSON(&body); err != nil {
		jsonMsg(c, I18nWeb(c, "somethingWentWrong"), err)
		return
	}
	squad := &model.Squad{Name: body.Name, SubFormat: body.SubFormat, Items: body.Items}
	if body.Settings != nil {
		squad.Settings = *body.Settings
	}
	squad, err := a.squadService.Create(squad)
	if err != nil {
		jsonMsg(c, I18nWeb(c, "somethingWentWrong"), err)
		return
	}
	jsonMsgObj(c, I18nWeb(c, "pages.squads.toasts.saved"), squad, nil)
}

func (a *SquadController) update(c *gin.Context) {
	id, ok := squadID(c)
	if !ok {
		return
	}
	var body SquadBody
	if err := c.ShouldBindJSON(&body); err != nil {
		jsonMsg(c, I18nWeb(c, "somethingWentWrong"), err)
		return
	}
	next := &model.Squad{Name: body.Name, SubFormat: body.SubFormat, Items: body.Items}
	if body.Settings != nil {
		next.Settings = *body.Settings
	} else if current, err := a.squadService.Get(id); err == nil {
		next.Settings = current.Settings
	}
	squad, needRestart, err := a.squadService.Update(&a.inboundService, id, next)
	// Members already moved before a failure keep their new keys, and those still need it.
	if needRestart {
		a.xrayService.SetToNeedRestart()
	}
	if squad != nil {
		notifyClientsChanged()
	}
	if err != nil {
		jsonMsg(c, I18nWeb(c, "somethingWentWrong"), err)
		return
	}
	jsonMsgObj(c, I18nWeb(c, "pages.squads.toasts.saved"), squad, nil)
}

func (a *SquadController) del(c *gin.Context) {
	id, ok := squadID(c)
	if !ok {
		return
	}
	if err := a.squadService.Delete(id); err != nil {
		jsonMsg(c, I18nWeb(c, "somethingWentWrong"), err)
		return
	}
	jsonMsgObj(c, I18nWeb(c, "pages.squads.toasts.deleted"), id, nil)
}

func (a *SquadController) assign(c *gin.Context) {
	var body SquadAssignBody
	if err := c.ShouldBindJSON(&body); err != nil {
		jsonMsg(c, I18nWeb(c, "somethingWentWrong"), err)
		return
	}
	needRestart, err := a.squadService.Assign(&a.inboundService, body.Emails, body.SquadId)
	if needRestart {
		a.xrayService.SetToNeedRestart()
	}
	notifyClientsChanged()
	if err != nil {
		jsonMsg(c, I18nWeb(c, "somethingWentWrong"), err)
		return
	}
	jsonMsgObj(c, I18nWeb(c, "pages.squads.toasts.assigned"), len(body.Emails), nil)
}
