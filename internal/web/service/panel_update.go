package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/mhsanaei/3x-ui/v3/internal/config"
	"github.com/mhsanaei/3x-ui/v3/internal/logger"
)

const (
	panelReleasesLimit    = 30
	maxPanelReleasesBytes = 8 << 20
	devReleaseTag         = "dev-latest"
)

// Tests and forks point these elsewhere; the defaults follow config.ReleaseRepo.
var (
	panelReleasesURL = "https://api.github.com/repos/" + config.ReleaseRepo + "/releases?per_page=" + strconv.Itoa(panelReleasesLimit)
	panelRawURL      = "https://raw.githubusercontent.com/" + config.ReleaseRepo
)

var releaseCommitPattern = regexp.MustCompile(`\(([0-9a-f]{7,40})\)`)

// PanelRelease is one published panel build: a stable tag or the rolling dev-latest.
type PanelRelease struct {
	Tag         string `json:"tag" example:"v3.12.1"`
	Name        string `json:"name" example:"v3.12.1"`
	Prerelease  bool   `json:"prerelease" example:"false"`
	Commit      string `json:"commit" example:"59ce3b4"`
	PublishedAt int64  `json:"publishedAt" example:"1796490000"`
	URL         string `json:"url" example:"https://github.com/postalie/bog-ui/releases/tag/v3.12.1"`
}

// PanelUpdateInfo lists the builds this panel can switch to and whether it can do it itself.
type PanelUpdateInfo struct {
	Current       string         `json:"current" example:"3.12.1"`
	CurrentCommit string         `json:"currentCommit" example:""`
	Repo          string         `json:"repo" example:"postalie/bog-ui"`
	CanUpdate     bool           `json:"canUpdate" example:"true"`
	Reason        string         `json:"reason,omitempty" example:""`
	Releases      []PanelRelease `json:"releases"`
}

// PanelUpdateStatus is update.sh's report for one run (update-status.json).
type PanelUpdateStatus struct {
	RunId      string `json:"runId" example:"1796490000123456789"`
	State      string `json:"state" example:"running"`
	ExitCode   int    `json:"exitCode" example:"0"`
	FinishedAt int64  `json:"finishedAt" example:"0"`
}

// PanelUpdateService switches this panel to a published build by running update.sh detached:
// the script stops and restarts the panel, so it must outlive this process.
type PanelUpdateService struct {
	settings SettingService
}

var panelUpdateRun struct {
	sync.Mutex
	id      string
	started time.Time
}

// panelSelfUpdateBlocker says why this host cannot update itself, or "" when it can.
func panelSelfUpdateBlocker() string {
	if runtime.GOOS != "linux" {
		return "self-update needs Linux"
	}
	if _, err := os.Stat("/.dockerenv"); err == nil {
		return "running in Docker: pull a new image instead"
	}
	if _, err := os.Stat("/run/systemd/system"); err != nil {
		return "self-update needs systemd"
	}
	if _, err := exec.LookPath("systemd-run"); err != nil {
		return "systemd-run is missing"
	}
	return ""
}

// Releases reads the published builds of config.ReleaseRepo, newest first.
func (s *PanelUpdateService) Releases(ctx context.Context) (*PanelUpdateInfo, error) {
	info := &PanelUpdateInfo{
		Current: config.GetBaseVersion(), CurrentCommit: config.GetBuildCommit(), Repo: config.ReleaseRepo,
		Releases: []PanelRelease{},
	}
	info.Reason = panelSelfUpdateBlocker()
	info.CanUpdate = info.Reason == ""

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, panelReleasesURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	resp, err := s.settings.NewProxiedHTTPClient(15 * time.Second).Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxPanelReleasesBytes))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		var apiErr struct {
			Message string `json:"message"`
		}
		if json.Unmarshal(body, &apiErr) == nil && apiErr.Message != "" {
			return nil, fmt.Errorf("GitHub API error: %s", apiErr.Message)
		}
		return nil, fmt.Errorf("GitHub API returned %s", resp.Status)
	}
	var raw []struct {
		TagName         string    `json:"tag_name"`
		Name            string    `json:"name"`
		Draft           bool      `json:"draft"`
		Prerelease      bool      `json:"prerelease"`
		PublishedAt     time.Time `json:"published_at"`
		HTMLURL         string    `json:"html_url"`
		TargetCommitish string    `json:"target_commitish"`
		Assets          []struct {
			UpdatedAt time.Time `json:"updated_at"`
		} `json:"assets"`
	}
	if err := json.Unmarshal(body, &raw); err != nil {
		return nil, err
	}
	for _, r := range raw {
		if r.Draft || r.TagName == "" {
			continue
		}
		release := PanelRelease{
			Tag: r.TagName, Name: r.Name, Prerelease: r.Prerelease || r.TagName == devReleaseTag,
			PublishedAt: r.PublishedAt.Unix(), URL: r.HTMLURL,
		}
		// dev-latest is refreshed in place, so its newest asset dates the build, not the release.
		for _, asset := range r.Assets {
			if asset.UpdatedAt.Unix() > release.PublishedAt {
				release.PublishedAt = asset.UpdatedAt.Unix()
			}
		}
		if m := releaseCommitPattern.FindStringSubmatch(r.Name); m != nil {
			release.Commit = m[1]
		} else if isHexCommit(r.TargetCommitish) {
			release.Commit = r.TargetCommitish
		}
		if len(release.Commit) > 7 {
			release.Commit = release.Commit[:7]
		}
		info.Releases = append(info.Releases, release)
	}
	return info, nil
}

func isHexCommit(s string) bool {
	if len(s) < 7 || len(s) > 40 {
		return false
	}
	for _, c := range s {
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}
	return true
}

// Start runs update.sh for tag detached from this process and returns the run id to poll.
func (s *PanelUpdateService) Start(ctx context.Context, tag string) (string, error) {
	if reason := panelSelfUpdateBlocker(); reason != "" {
		return "", errors.New(reason)
	}
	tag = strings.TrimSpace(tag)
	info, err := s.Releases(ctx)
	if err != nil {
		return "", err
	}
	known := false
	for _, release := range info.Releases {
		if release.Tag == tag {
			known = true
			break
		}
	}
	if !known {
		return "", fmt.Errorf("release %q is not published in %s", tag, config.ReleaseRepo)
	}

	panelUpdateRun.Lock()
	defer panelUpdateRun.Unlock()
	if panelUpdateRun.id != "" && time.Since(panelUpdateRun.started) < 15*time.Minute {
		if status := readPanelUpdateStatus(); status == nil || status.RunId != panelUpdateRun.id || status.State == "running" {
			return "", errors.New("an update is already running")
		}
	}
	runId := strconv.FormatInt(time.Now().UnixNano(), 10)
	statusFile := config.GetUpdateStatusFilePath()
	if err := writePanelUpdateStatus(PanelUpdateStatus{RunId: runId, State: "running"}); err != nil {
		return "", err
	}
	// update.sh and the unit files come from the release itself; the rolling dev build follows main.
	scriptRef := tag
	if tag == devReleaseTag {
		scriptRef = "main"
	}
	args := []string{
		"--unit=x-ui-update-" + runId, "--collect", "--quiet",
		"--setenv=XUI_UPDATE_TAG=" + tag,
		"--setenv=XUI_UPDATE_RUN_ID=" + runId,
		"--setenv=XUI_UPDATE_STATUS_FILE=" + statusFile,
		"--setenv=XUI_UPDATE_SCRIPT_URL=" + panelRawURL + "/" + scriptRef + "/update.sh",
	}
	if proxy := s.settings.PanelEgressProxyURL(); proxy != "" {
		args = append(args, "--setenv=XUI_UPDATE_PROXY="+proxy)
	}
	args = append(args, "/bin/bash", "-c", panelUpdateLauncher)
	cmdCtx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if out, err := exec.CommandContext(cmdCtx, "systemd-run", args...).CombinedOutput(); err != nil {
		_ = writePanelUpdateStatus(PanelUpdateStatus{RunId: runId, State: "failed", ExitCode: 1, FinishedAt: time.Now().Unix()})
		return "", fmt.Errorf("starting the update failed: %s (%w)", strings.TrimSpace(string(out)), err)
	}
	panelUpdateRun.id, panelUpdateRun.started = runId, time.Now()
	logger.Infof("panel update to %s started (run %s)", tag, runId)
	return runId, nil
}

// panelUpdateLauncher fetches update.sh and hands over to it; a failed download is reported in
// the status file itself, since update.sh never ran to do it.
const panelUpdateLauncher = `f=$(mktemp) || exit 1
if ! curl -fsSL --retry 3 --connect-timeout 15 ${XUI_UPDATE_PROXY:+--proxy "$XUI_UPDATE_PROXY"} -o "$f" "$XUI_UPDATE_SCRIPT_URL"; then
  printf '{"runId":"%s","state":"failed","exitCode":1,"finishedAt":%s}\n' "$XUI_UPDATE_RUN_ID" "$(date +%s)" > "$XUI_UPDATE_STATUS_FILE"
  exit 1
fi
exec bash "$f"`

// Status reports the run's state; another or no run on file reads as "unknown".
func (s *PanelUpdateService) Status(runId string) PanelUpdateStatus {
	status := readPanelUpdateStatus()
	if status == nil || status.RunId != runId {
		return PanelUpdateStatus{RunId: runId, State: "unknown"}
	}
	return *status
}

func readPanelUpdateStatus() *PanelUpdateStatus {
	body, err := os.ReadFile(config.GetUpdateStatusFilePath())
	if err != nil {
		return nil
	}
	var status PanelUpdateStatus
	if json.Unmarshal(body, &status) != nil {
		return nil
	}
	return &status
}

func writePanelUpdateStatus(status PanelUpdateStatus) error {
	body, err := json.Marshal(status)
	if err != nil {
		return err
	}
	path := config.GetUpdateStatusFilePath()
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, append(body, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
