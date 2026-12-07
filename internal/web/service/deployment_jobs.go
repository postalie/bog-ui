package service

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/mhsanaei/3x-ui/v3/internal/tlspin"
)

type DeploymentJob struct {
	ID         string               `json:"id"`
	Status     string               `json:"status"`
	Phase      string               `json:"phase,omitempty"`
	TLSPinning *tlspin.PinningState `json:"tlsPinning,omitempty"`
	Error      string               `json:"error,omitempty"`
	CertFile   string               `json:"certFile,omitempty"`
	KeyFile    string               `json:"keyFile,omitempty"`
	CreatedAt  int64                `json:"createdAt"`
}

type deploymentJobContextKey struct{}

func ReportDeploymentPinningResult(ctx context.Context, state tlspin.PinningState) {
	id, _ := ctx.Value(deploymentJobContextKey{}).(string)
	if id == "" {
		return
	}
	deploymentJobs.Lock()
	defer deploymentJobs.Unlock()
	if job, ok := deploymentJobs.items[id]; ok && job.Status == "running" {
		job.TLSPinning = &state
		deploymentJobs.items[id] = job
	}
}

func ReportDeploymentPhase(ctx context.Context, phase string) {
	id, _ := ctx.Value(deploymentJobContextKey{}).(string)
	if id == "" {
		return
	}
	deploymentJobs.Lock()
	defer deploymentJobs.Unlock()
	if job, ok := deploymentJobs.items[id]; ok && job.Status == "running" {
		job.Phase = phase
		deploymentJobs.items[id] = job
	}
}

var deploymentJobs = struct {
	sync.Mutex
	items   map[string]DeploymentJob
	running bool
}{items: map[string]DeploymentJob{}}

func StartDeploymentJob(run func(context.Context) (string, string, error)) (DeploymentJob, error) {
	deploymentJobs.Lock()
	defer deploymentJobs.Unlock()
	if deploymentJobs.running {
		return DeploymentJob{}, fmt.Errorf("another domain/certificate operation is still running")
	}
	for id, job := range deploymentJobs.items {
		if time.Now().Unix()-job.CreatedAt > 3600 {
			delete(deploymentJobs.items, id)
		}
	}
	job := DeploymentJob{ID: uuid.NewString(), Status: "running", CreatedAt: time.Now().Unix()}
	deploymentJobs.items[job.ID] = job
	deploymentJobs.running = true
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 12*time.Minute)
		defer cancel()
		ctx = context.WithValue(ctx, deploymentJobContextKey{}, job.ID)
		cert, key, err := run(ctx)
		deploymentJobs.Lock()
		defer deploymentJobs.Unlock()
		finished := deploymentJobs.items[job.ID]
		finished.Status = "done"
		finished.CertFile = cert
		finished.KeyFile = key
		if err != nil {
			finished.Status = "failed"
			finished.Error = err.Error()
		}
		deploymentJobs.items[job.ID] = finished
		deploymentJobs.running = false
	}()
	return job, nil
}

func GetDeploymentJob(id string) (DeploymentJob, bool) {
	deploymentJobs.Lock()
	defer deploymentJobs.Unlock()
	job, ok := deploymentJobs.items[id]
	return job, ok
}

func (s *SettingService) IssueManagedCertificate(ctx context.Context, domain string) (string, string, error) {
	if runtime.GOOS != "linux" {
		return "", "", fmt.Errorf("managed certificate issuance requires Linux")
	}
	deploymentLock.Lock()
	defer deploymentLock.Unlock()
	if !ValidDeploymentDomain(domain) {
		return "", "", fmt.Errorf("invalid domain")
	}
	options, err := s.GetDeploymentOptions()
	if err != nil {
		return "", "", err
	}
	_, managedErr := os.Stat(nginxSiteConfPath)
	webroot := options.Nginx || managedErr == nil
	if webroot && domain != options.PanelDomain && domain != options.SubscriptionDomain && domain != options.InboundDomain {
		path := filepath.Join(filepath.Dir(nginxSiteConfPath), "x-ui-acme-"+domain+".conf")
		content := fmt.Sprintf("server { listen 80; server_name %s; location ^~ /.well-known/acme-challenge/ { root %s; } location / { return 404; } }\n", domain, deploymentWebroot)
		if err := applyNginxFiles(ctx, map[string][]byte{path: []byte(content)}); err != nil {
			return "", "", err
		}
	}
	return issueDeploymentCertificate(ctx, domain, webroot, options.Email)
}
