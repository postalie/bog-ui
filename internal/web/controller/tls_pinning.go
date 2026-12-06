package controller

import (
	"context"
	"strconv"

	"github.com/gin-gonic/gin"

	"github.com/mhsanaei/3x-ui/v3/internal/tlspin"
	"github.com/mhsanaei/3x-ui/v3/internal/web/entity"
	"github.com/mhsanaei/3x-ui/v3/internal/web/middleware"
	"github.com/mhsanaei/3x-ui/v3/internal/web/service"
	"github.com/mhsanaei/3x-ui/v3/internal/web/session"
	"github.com/mhsanaei/3x-ui/v3/internal/web/websocket"
)

func (a *InboundController) tlsFingerprintState(c *gin.Context) {
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil {
		jsonObj(c, nil, err)
		return
	}
	state, err := a.inboundService.TLSFingerprintState(c.Request.Context(), id)
	jsonObj(c, state, err)
}

func (a *InboundController) applyTLSFingerprint(c *gin.Context) {
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil {
		jsonObj(c, nil, err)
		return
	}
	var request tlspin.PinningRequest
	if err := c.ShouldBindJSON(&request); err != nil {
		jsonObj(c, nil, err)
		return
	}
	job, err := service.StartDeploymentJob(func(ctx context.Context) (string, string, error) {
		state, err := a.inboundService.ApplyTLSFingerprint(ctx, id, request)
		if err != nil {
			return "", "", err
		}
		service.ReportDeploymentPinningResult(ctx, state)
		websocket.BroadcastInvalidate(websocket.MessageTypeInbounds)
		notifyClientsChanged()
		if state.Certificate == nil {
			return "", "", nil
		}
		return state.Certificate.CertFile, state.Certificate.KeyFile, nil
	})
	jsonObj(c, job, err)
}

func (a *InboundController) createTLSFingerprint(c *gin.Context) {
	request, ok := middleware.BindAndValidate[entity.PinningDraftRequest](c)
	if !ok {
		return
	}
	userID := session.GetLoginUser(c).Id
	job, err := service.StartDeploymentJob(func(ctx context.Context) (string, string, error) {
		state, err := a.inboundService.CreateTLSFingerprint(ctx, *request, userID)
		if err != nil {
			return "", "", err
		}
		service.ReportDeploymentPinningResult(ctx, state)
		websocket.BroadcastInvalidate(websocket.MessageTypeInbounds)
		notifyClientsChanged()
		if state.Certificate == nil {
			return "", "", nil
		}
		return state.Certificate.CertFile, state.Certificate.KeyFile, nil
	})
	jsonObj(c, job, err)
}
