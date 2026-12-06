package controller

import (
	"context"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/mhsanaei/3x-ui/v3/internal/web/service"
)

func (a *ServerController) configureDeployment(c *gin.Context) {
	var options service.DeploymentOptions
	if err := c.ShouldBindJSON(&options); err != nil {
		jsonObj(c, nil, err)
		return
	}
	if err := options.Validate(); err != nil {
		jsonObj(c, nil, err)
		return
	}
	job, err := service.StartDeploymentJob(func(ctx context.Context) (string, string, error) {
		return "", "", a.settingService.ConfigureDeployment(ctx, options)
	})
	jsonObj(c, job, err)
}

func (a *ServerController) issueCertificate(c *gin.Context) {
	var request struct {
		Domain string `json:"domain"`
		NodeId int    `json:"nodeId"`
	}
	if err := c.ShouldBindJSON(&request); err != nil {
		jsonObj(c, nil, err)
		return
	}
	domain := strings.ToLower(strings.TrimSpace(request.Domain))
	job, err := service.StartDeploymentJob(func(ctx context.Context) (string, string, error) {
		if request.NodeId > 0 {
			return a.nodeService.IssueCertificate(ctx, request.NodeId, domain)
		}
		return a.settingService.IssueManagedCertificate(ctx, domain)
	})
	jsonObj(c, job, err)
}

func (a *ServerController) deploymentJob(c *gin.Context) {
	job, ok := service.GetDeploymentJob(c.Param("id"))
	if !ok {
		c.Status(http.StatusNotFound)
		return
	}
	jsonObj(c, job, nil)
}
