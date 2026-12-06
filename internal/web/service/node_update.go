package service

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/mhsanaei/3x-ui/v3/internal/config"
	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/logger"
	"github.com/mhsanaei/3x-ui/v3/internal/util/version"
	"github.com/mhsanaei/3x-ui/v3/internal/web/runtime"
)

const (
	nodeUpdateChannelRelease = "release"
	nodeUpdateChannelDev     = "dev"
	defaultNodeUpdateTime    = "04:00"
	// nodeUpdateWindow lets a schedule fire late (master restarting at that minute) but not hours late.
	nodeUpdateWindow = time.Hour
)

// NodeUpdateResult is one node's outcome of an update request.
type NodeUpdateResult struct {
	NodeId int    `json:"nodeId" example:"1"`
	Name   string `json:"name" example:"de-fra-1"`
	RunId  string `json:"runId,omitempty" example:"1796490000123456789"`
	Result string `json:"result" example:"started"`
	Error  string `json:"error,omitempty" example:""`
}

func normalizeNodeAutoUpdate(n *model.Node) error {
	if n.AutoUpdateChannel != nodeUpdateChannelDev {
		n.AutoUpdateChannel = nodeUpdateChannelRelease
	}
	n.AutoUpdateTime = strings.TrimSpace(n.AutoUpdateTime)
	if n.AutoUpdateTime == "" {
		n.AutoUpdateTime = defaultNodeUpdateTime
	}
	if _, err := time.Parse("15:04", n.AutoUpdateTime); err != nil {
		return fmt.Errorf("auto-update time must be HH:MM, got %q", n.AutoUpdateTime)
	}
	days, err := parseUpdateDays(n.AutoUpdateDays)
	if err != nil {
		return err
	}
	parts := make([]string, 0, len(days))
	for _, d := range days {
		parts = append(parts, strconv.Itoa(int(d)))
	}
	n.AutoUpdateDays = strings.Join(parts, ",")
	return nil
}

// parseUpdateDays reads "1,3,5" (Go weekdays, Sunday = 0); empty means every day.
func parseUpdateDays(raw string) ([]time.Weekday, error) {
	var days []time.Weekday
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		n, err := strconv.Atoi(part)
		if err != nil || n < 0 || n > 6 {
			return nil, fmt.Errorf("auto-update days must be weekdays 0-6, got %q", part)
		}
		if !slices.Contains(days, time.Weekday(n)) {
			days = append(days, time.Weekday(n))
		}
	}
	slices.Sort(days)
	return days, nil
}

// autoUpdateDue reports whether node's schedule has a run at or before now, within the window,
// that has not run yet; it returns that scheduled moment.
func autoUpdateDue(node *model.Node, now time.Time) (time.Time, bool) {
	at, err := time.Parse("15:04", node.AutoUpdateTime)
	if err != nil {
		return time.Time{}, false
	}
	scheduled := time.Date(now.Year(), now.Month(), now.Day(), at.Hour(), at.Minute(), 0, 0, now.Location())
	if now.Before(scheduled) {
		scheduled = scheduled.AddDate(0, 0, -1)
	}
	if now.Sub(scheduled) > nodeUpdateWindow || node.AutoUpdateLastAt >= scheduled.Unix() {
		return scheduled, false
	}
	days, err := parseUpdateDays(node.AutoUpdateDays)
	if err != nil {
		return scheduled, false
	}
	if len(days) > 0 && !slices.Contains(days, scheduled.Weekday()) {
		return scheduled, false
	}
	return scheduled, true
}

// releaseForChannel picks the build a channel follows: the newest stable tag, or dev-latest.
func releaseForChannel(info *PanelUpdateInfo, channel string) (*PanelRelease, error) {
	for i := range info.Releases {
		release := &info.Releases[i]
		if channel == nodeUpdateChannelDev && release.Tag == devReleaseTag {
			return release, nil
		}
		if channel != nodeUpdateChannelDev && release.Tag != devReleaseTag && !release.Prerelease {
			return release, nil
		}
	}
	return nil, fmt.Errorf("no %s build is published in %s", channel, config.ReleaseRepo)
}

// releaseForMasterVersion is the published build this master runs, for "update all to mine".
func releaseForMasterVersion(info *PanelUpdateInfo) (*PanelRelease, error) {
	for i := range info.Releases {
		release := &info.Releases[i]
		if info.CurrentCommit != "" && release.Tag == devReleaseTag {
			return release, nil
		}
		if info.CurrentCommit == "" && strings.TrimPrefix(release.Tag, "v") == info.Current {
			return release, nil
		}
	}
	return nil, fmt.Errorf("this panel's version %s is not published in %s", masterVersionLabel(info), config.ReleaseRepo)
}

func masterVersionLabel(info *PanelUpdateInfo) string {
	if info.CurrentCommit != "" {
		return "dev+" + info.CurrentCommit
	}
	return "v" + info.Current
}

// nodeRunsRelease compares a node's reported panel version with a published build.
func nodeRunsRelease(panelVersion string, release *PanelRelease) bool {
	version := strings.TrimSpace(panelVersion)
	if release.Tag == devReleaseTag {
		commit, ok := strings.CutPrefix(version, "dev+")
		return ok && release.Commit != "" && strings.HasPrefix(commit, release.Commit[:min(len(release.Commit), len(commit))])
	}
	return strings.TrimPrefix(version, "v") == strings.TrimPrefix(release.Tag, "v")
}

// releaseIsUpgrade reports whether a node should move to target: a stable target never replaces a
// newer stable version, while dev builds and unreadable versions take it.
func releaseIsUpgrade(panelVersion string, target *PanelRelease) bool {
	if nodeRunsRelease(panelVersion, target) {
		return false
	}
	if target.Tag == devReleaseTag {
		return true
	}
	if cmp, ok := version.Compare(target.Tag, panelVersion); ok {
		return cmp > 0
	}
	return true
}

func (s *NodeService) updateTarget(id int) (*model.Node, *runtime.Remote, error) {
	node, mgr, err := s.restartTarget(id)
	if err != nil {
		return nil, nil, err
	}
	remote, err := mgr.RemoteFor(node)
	if err != nil {
		return nil, nil, err
	}
	return node, remote, nil
}

// UpdatePanel has node id update its own panel to tag and returns the run id to poll.
func (s *NodeService) UpdatePanel(ctx context.Context, id int, tag string) (string, error) {
	_, remote, err := s.updateTarget(id)
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(ctx, 40*time.Second)
	defer cancel()
	return remote.UpdatePanel(ctx, strings.TrimSpace(tag))
}

// PanelUpdateStatus reads node id's report on an update run.
func (s *NodeService) PanelUpdateStatus(ctx context.Context, id int, runId string) (*runtime.PanelUpdateState, error) {
	_, remote, err := s.updateTarget(id)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	return remote.PanelUpdateStatus(ctx, runId)
}

// UpdateAllToMaster asks every enabled, online node that runs an older or other-channel build than
// this master to switch to the master's published build; a newer stable node is left alone.
func (s *NodeService) UpdateAllToMaster(ctx context.Context) ([]NodeUpdateResult, error) {
	info, err := (&PanelUpdateService{}).Releases(ctx)
	if err != nil {
		return nil, err
	}
	target, err := releaseForMasterVersion(info)
	if err != nil {
		return nil, err
	}
	var nodes []*model.Node
	if err := database.GetDB().Where("enable = ?", true).Order("id").Find(&nodes).Error; err != nil {
		return nil, err
	}
	results := make([]NodeUpdateResult, 0, len(nodes))
	for _, node := range nodes {
		result := NodeUpdateResult{NodeId: node.Id, Name: node.Name}
		switch {
		case node.Status != "online":
			result.Result = "offline"
		case nodeRunsRelease(node.PanelVersion, target):
			result.Result = "current"
		case !releaseIsUpgrade(node.PanelVersion, target):
			result.Result = "newer"
		default:
			runId, err := s.UpdatePanel(ctx, node.Id, target.Tag)
			if err != nil {
				result.Result, result.Error = "failed", err.Error()
			} else {
				result.Result, result.RunId = "started", runId
			}
		}
		results = append(results, result)
	}
	return results, nil
}

// RunScheduledUpdates starts the updates whose schedule is due at now; the job calls it each minute.
func (s *NodeService) RunScheduledUpdates(ctx context.Context, now time.Time) {
	var nodes []*model.Node
	if err := database.GetDB().Where("enable = ? AND auto_update = ?", true, true).Order("id").Find(&nodes).Error; err != nil {
		logger.Warning("node auto-update: list nodes:", err)
		return
	}
	var info *PanelUpdateInfo
	for _, node := range nodes {
		scheduled, due := autoUpdateDue(node, now)
		if !due {
			continue
		}
		result := s.scheduledUpdate(ctx, node, &info)
		logger.Infof("node auto-update: %s (%s scheduled %s): %s", node.Name, node.AutoUpdateChannel, scheduled.Format("2006-01-02 15:04"), result)
		if err := database.GetDB().Model(&model.Node{}).Where("id = ?", node.Id).Updates(map[string]any{
			"auto_update_last_at": now.Unix(), "auto_update_last_result": result,
		}).Error; err != nil {
			logger.Warning("node auto-update: record result:", err)
		}
	}
}

func (s *NodeService) scheduledUpdate(ctx context.Context, node *model.Node, info **PanelUpdateInfo) string {
	if node.Status != "online" {
		return "skipped: node offline"
	}
	if *info == nil {
		fetched, err := (&PanelUpdateService{}).Releases(ctx)
		if err != nil {
			return "failed: " + err.Error()
		}
		*info = fetched
	}
	target, err := releaseForChannel(*info, node.AutoUpdateChannel)
	if err != nil {
		return "failed: " + err.Error()
	}
	label := target.Tag
	if target.Tag == devReleaseTag && target.Commit != "" {
		label = "dev+" + target.Commit
	}
	if !releaseIsUpgrade(node.PanelVersion, target) {
		return "up to date (" + label + ")"
	}
	if _, err := s.UpdatePanel(ctx, node.Id, target.Tag); err != nil {
		if errors.Is(err, runtime.ErrPanelUpdateUnsupported) {
			return "failed: node panel too old to update from the master"
		}
		return "failed: " + err.Error()
	}
	return "started " + label
}

// IssueCertificate has node id issue a certificate for domain on itself and returns its paths there.
func (s *NodeService) IssueCertificate(ctx context.Context, id int, domain string) (string, string, error) {
	_, remote, err := s.updateTarget(id)
	if err != nil {
		return "", "", err
	}
	return remote.IssueCertificate(ctx, domain)
}
