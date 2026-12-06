package controller

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"

	"github.com/mhsanaei/3x-ui/v3/internal/logger"
	"github.com/mhsanaei/3x-ui/v3/internal/web/entity"
	"github.com/mhsanaei/3x-ui/v3/internal/web/middleware"
	"github.com/mhsanaei/3x-ui/v3/internal/web/service"
	"github.com/mhsanaei/3x-ui/v3/internal/web/service/panel"
	"github.com/mhsanaei/3x-ui/v3/internal/web/session"
)

// SetupTokenHeader carries the installer's one-time token on every wizard request.
const SetupTokenHeader = "X-Setup-Token"

const (
	setupLimiterName  = "\x00setup"
	minSetupPassword  = 8
	maxSetupPassword  = 128
	maxSetupClientLen = 64
)

// SetupController serves the first-run wizard: no session exists yet, so the installer's
// token authorizes each call until /setup/api/finish turns it into a login.
type SetupController struct {
	setupService   service.SetupService
	settingService service.SettingService
	serverService  service.ServerService
	inboundService service.InboundService
	xrayService    service.XrayService
	userService    panel.UserService
	panelService   panel.PanelService
	// ranDeployment: a domain change finished during the wizard; listeners read theirs at start.
	ranDeployment bool
	// postgresDSN is the database chosen in the wizard; finish moves the data there. Memory only,
	// since it holds a password.
	dbMu        sync.Mutex
	postgresDSN string
}

// NewSetupController mounts the wizard page and its API on the base-path group.
func NewSetupController(g *gin.RouterGroup) *SetupController {
	a := &SetupController{}
	g.GET("/setup", a.page)
	api := g.Group("/setup/api", middleware.MaxBodyBytes(64<<10), a.requireToken)
	api.POST("/status", a.status)
	api.POST("/panelDomain", a.panelDomain)
	api.POST("/subDomain", a.subDomain)
	api.GET("/job/:id", a.job)
	api.POST("/credentials", a.credentials)
	api.POST("/database", a.database)
	api.POST("/certificate", a.certificate)
	api.POST("/front", a.front)
	api.POST("/finish", a.finish)
	return a
}

// page serves the wizard while one is pending and sends everyone else to the login page.
func (a *SetupController) page(c *gin.Context) {
	if !a.setupService.Pending() {
		basePath := c.GetString("base_path")
		if basePath == "" {
			basePath = "/"
		}
		c.Redirect(http.StatusFound, basePath)
		return
	}
	c.Header("Cache-Control", "no-store")
	// The panel-domain step polls https://<new domain> to see the restarted panel come up there.
	c.Header("Content-Security-Policy", middleware.ContentSecurityPolicy(c.GetString("csp_nonce"), "'self' https:"))
	serveDistPage(c, "setup.html")
}

func (a *SetupController) requireToken(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	ip := getRemoteIp(c)
	if _, ok := defaultLoginLimiter.allow(ip, setupLimiterName); !ok {
		c.AbortWithStatusJSON(http.StatusOK, entity.Msg{Success: false, Msg: I18nWeb(c, "bog.setup.tooManyAttempts")})
		return
	}
	err := a.setupService.CheckToken(c.GetHeader(SetupTokenHeader))
	switch {
	case errors.Is(err, service.ErrSetupCompleted):
		defaultLoginLimiter.registerSuccess(ip, setupLimiterName)
		c.AbortWithStatusJSON(http.StatusOK, entity.Msg{Success: false, Msg: I18nWeb(c, "bog.setup.completed"), Obj: gin.H{"completed": true}})
		return
	case err != nil:
		defaultLoginLimiter.registerFailure(ip, setupLimiterName)
		logger.Warningf("setup: rejected token from IP=%q", ip)
		c.AbortWithStatusJSON(http.StatusOK, entity.Msg{Success: false, Msg: I18nWeb(c, "bog.setup.badToken"), Obj: gin.H{"badToken": true}})
		return
	}
	defaultLoginLimiter.registerSuccess(ip, setupLimiterName)
	c.Next()
}

func (a *SetupController) status(c *gin.Context) {
	ipv4, ipv6 := a.serverService.PublicAddresses()
	username := ""
	if user, err := a.userService.GetFirstUser(); err == nil {
		username = user.Username
	}
	state, err := a.setupService.State(ipv4, ipv6, username)
	jsonObj(c, state, err)
}

func (a *SetupController) subDomain(c *gin.Context) {
	var req struct {
		Domain string `json:"domain"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		jsonObj(c, nil, err)
		return
	}
	job, err := a.setupService.StartSubDomain(req.Domain)
	jsonObj(c, job, err)
}

// panelDomain sets the panel's own domain when the installer could not; once applied the panel
// restarts behind nginx and the browser carries on at https://domain.
func (a *SetupController) panelDomain(c *gin.Context) {
	var req struct {
		Domain string `json:"domain"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		jsonObj(c, nil, err)
		return
	}
	job, err := a.setupService.StartPanelDomain(req.Domain, func() {
		if err := a.panelService.RestartPanel(5 * time.Second); err != nil {
			logger.Warning("setup: restart onto the panel domain:", err)
		}
	})
	jsonObj(c, job, err)
}

func (a *SetupController) job(c *gin.Context) {
	job, ok := service.GetDeploymentJob(c.Param("id"))
	if !ok {
		jsonObj(c, nil, errors.New("job not found"))
		return
	}
	if job.Status == "done" {
		a.ranDeployment = true
	}
	jsonObj(c, job, nil)
}

func (a *SetupController) credentials(c *gin.Context) {
	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		jsonObj(c, nil, err)
		return
	}
	req.Username = strings.TrimSpace(req.Username)
	switch {
	case req.Username == "" || len(req.Username) > panel.MaxUsernameLength:
		jsonMsg(c, I18nWeb(c, "bog.setup.badUsername"), errors.New(""))
		return
	case utf8.RuneCountInString(req.Password) < minSetupPassword || len(req.Password) > maxSetupPassword:
		jsonMsg(c, I18nWeb(c, "bog.setup.badPassword"), errors.New(""))
		return
	}
	err := a.userService.UpdateFirstUser(req.Username, req.Password)
	jsonObj(c, nil, err)
}

// certificate issues the 443 front's certificate in a job; the front then uses it by domain.
func (a *SetupController) certificate(c *gin.Context) {
	var req struct {
		Domain string `json:"domain"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		jsonObj(c, nil, err)
		return
	}
	domain := strings.ToLower(strings.TrimSpace(req.Domain))
	job, err := service.StartDeploymentJob(func(ctx context.Context) (string, string, error) {
		return a.settingService.IssueManagedCertificate(ctx, domain)
	})
	jsonObj(c, job, err)
}

func (a *SetupController) front(c *gin.Context) {
	var req service.SetupFrontRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		jsonObj(c, nil, err)
		return
	}
	if utf8.RuneCountInString(strings.TrimSpace(req.ClientEmail)) > maxSetupClientLen {
		jsonMsg(c, I18nWeb(c, "bog.setup.badClient"), errors.New(""))
		return
	}
	user, err := a.userService.GetFirstUser()
	if err != nil {
		jsonObj(c, nil, err)
		return
	}
	var keyMap map[string]any
	if req.Security == "reality" {
		keys, err := a.serverService.GetNewX25519Cert()
		if err != nil {
			jsonObj(c, nil, err)
			return
		}
		keyMap, _ = keys.(map[string]any)
	}
	inbound, subId, err := a.setupService.BuildFront(req, user.Id, keyMap)
	if err != nil {
		jsonObj(c, nil, err)
		return
	}
	if req.Security == "reality" {
		if problem := a.serverService.RealityTargetProblem(strings.TrimSpace(req.Target), strings.TrimSpace(req.ServerName)); problem != "" {
			jsonMsg(c, I18nWeb(c, "bog.setup.realityTargetBad"), errors.New(problem))
			return
		}
	}
	created, needRestart, err := a.inboundService.AddInbound(inbound)
	if err != nil {
		if !respondConfigProblems(c, err) {
			jsonObj(c, nil, err)
		}
		return
	}
	if needRestart {
		a.xrayService.SetToNeedRestart()
	}
	jsonObj(c, service.SetupFrontResult{
		InboundId: created.Id, Tag: created.Tag, SubscriptionURL: a.setupService.SubscriptionURL(subId),
	}, nil)
}

func (a *SetupController) setPostgresDSN(dsn string) {
	a.dbMu.Lock()
	a.postgresDSN = dsn
	a.dbMu.Unlock()
}

// database records the store the panel will run on: SQLite as installed, PostgreSQL installed
// here in a job, or an existing PostgreSQL checked right away.
func (a *SetupController) database(c *gin.Context) {
	var req struct {
		Mode string `json:"mode"`
		DSN  string `json:"dsn"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		jsonObj(c, nil, err)
		return
	}
	switch req.Mode {
	case "sqlite":
		a.setPostgresDSN("")
		jsonObj(c, nil, nil)
	case "external":
		dsn := strings.TrimSpace(req.DSN)
		if err := a.setupService.VerifyPostgresDSN(c.Request.Context(), dsn); err != nil {
			jsonMsg(c, I18nWeb(c, "bog.setup.dbConnectFailed"), err)
			return
		}
		a.setPostgresDSN(dsn)
		jsonObj(c, nil, nil)
	case "local":
		job, err := a.setupService.StartLocalPostgres(a.setPostgresDSN)
		jsonObj(c, job, err)
	default:
		jsonObj(c, nil, errors.New("mode must be sqlite, local or external"))
	}
}

// finish ends the wizard and signs the browser in, exactly as /login would.
func (a *SetupController) finish(c *gin.Context) {
	user, err := a.userService.GetFirstUser()
	if err != nil {
		jsonObj(c, nil, err)
		return
	}
	if err := a.setupService.Finish(); err != nil {
		jsonObj(c, nil, err)
		return
	}
	if err := session.SetLoginUser(c, user); err != nil {
		jsonObj(c, nil, err)
		return
	}
	logger.Infof("setup finished: username=%q, IP=%q", user.Username, getRemoteIp(c))
	a.dbMu.Lock()
	dsn := a.postgresDSN
	a.dbMu.Unlock()
	restarting, dbErr := false, ""
	if dsn != "" {
		// The switch restarts the panel itself, which also picks up a changed domain.
		if err := a.setupService.SwitchToPostgres(dsn); err != nil {
			dbErr = err.Error()
		} else {
			restarting = true
		}
	}
	if !restarting && a.ranDeployment {
		restarting = a.panelService.RestartPanel(3*time.Second) == nil
	}
	jsonObj(c, gin.H{"username": user.Username, "restarting": restarting, "databaseError": dbErr}, nil)
}
