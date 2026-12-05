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
)

type DeploymentJob struct {
	ID        string `json:"id"`
	Status    string `json:"status"`
	Error     string `json:"error,omitempty"`
	CertFile  string `json:"certFile,omitempty"`
	KeyFile   string `json:"keyFile,omitempty"`
	CreatedAt int64  `json:"createdAt"`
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
