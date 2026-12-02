package controller

import (
	"fmt"
	"strconv"

	"github.com/gin-gonic/gin"

	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/web/service"
	"github.com/mhsanaei/3x-ui/v3/internal/web/websocket"
)

type ExternalInboundController struct {
	service service.ExternalInboundService
}

func NewExternalInboundController(g *gin.RouterGroup) {
	a := &ExternalInboundController{}
	g = g.Group("/external")
	g.GET("", a.list)
	g.POST("", a.save)
	g.POST("/:id", a.save)
	g.POST("/:id/del", a.del)
}

func (a *ExternalInboundController) list(c *gin.Context) {
	items, err := a.service.List()
	jsonObj(c, items, err)
}

func externalInboundID(c *gin.Context) (int, error) {
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil || id < 1 {
		return 0, fmt.Errorf("invalid external inbound id")
	}
	return id, nil
}

func (a *ExternalInboundController) save(c *gin.Context) {
	id := 0
	if c.Param("id") != "" {
		var err error
		id, err = externalInboundID(c)
		if err != nil {
			jsonObj(c, nil, err)
			return
		}
	}
	var inbound model.ExternalInbound
	if err := c.ShouldBindJSON(&inbound); err != nil {
		jsonObj(c, nil, err)
		return
	}
	saved, err := a.service.Save(id, inbound)
	if err == nil {
		websocket.BroadcastInvalidate(websocket.MessageTypeInbounds)
		notifyClientsChanged()
	}
	jsonObj(c, saved, err)
}

func (a *ExternalInboundController) del(c *gin.Context) {
	id, err := externalInboundID(c)
	if err == nil {
		err = a.service.Delete(id)
	}
	if err == nil {
		websocket.BroadcastInvalidate(websocket.MessageTypeInbounds)
		notifyClientsChanged()
	}
	jsonObj(c, nil, err)
}
