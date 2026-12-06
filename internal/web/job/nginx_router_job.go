package job

import (
	"context"
	"time"

	"github.com/mhsanaei/3x-ui/v3/internal/logger"
	"github.com/mhsanaei/3x-ui/v3/internal/web/service"
)

// NginxRouterJob keeps the nginx SNI router's map in step with this server's inbounds behind it.
type NginxRouterJob struct {
	settingService service.SettingService
}

// NewNginxRouterJob creates the router sync job.
func NewNginxRouterJob() *NginxRouterJob {
	return new(NginxRouterJob)
}

// Run rewrites the router's map when an inbound behind it was added, changed or removed.
func (j *NginxRouterJob) Run() {
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	if err := j.settingService.SyncNginxRouter(ctx); err != nil {
		logger.Warning("nginx router sync:", err)
	}
}
