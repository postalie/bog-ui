package job

import (
	"context"
	"sync"
	"time"

	"github.com/mhsanaei/3x-ui/v3/internal/web/service"
)

// NodeAutoUpdateJob starts the scheduled panel updates of nodes, each at its own time.
type NodeAutoUpdateJob struct {
	nodeService service.NodeService
	loc         *time.Location
	running     sync.Mutex
}

// NewNodeAutoUpdateJob reads schedules in loc, the panel's configured timezone.
func NewNodeAutoUpdateJob(loc *time.Location) *NodeAutoUpdateJob {
	if loc == nil {
		loc = time.Local
	}
	return &NodeAutoUpdateJob{loc: loc}
}

func (j *NodeAutoUpdateJob) Run() {
	if !j.running.TryLock() {
		return
	}
	defer j.running.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	j.nodeService.RunScheduledUpdates(ctx, time.Now().In(j.loc))
}
