package service

import (
	"cmp"
	"context"
	"encoding/json"
	"maps"
	"slices"
	"sync"
	"time"

	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/logger"
	"github.com/mhsanaei/3x-ui/v3/internal/web/runtime"
)

// LocalDescendants returns read-only summaries of every node below this panel: its direct nodes
// and the sub-nodes they reported, so a parent learns each level of a deeper chain (#4983).
func (s *NodeService) LocalDescendants() ([]model.NodeSummary, error) {
	selfGuid, _ := (&SettingService{}).GetPanelGuid()
	db := database.GetDB()
	var nodes []*model.Node
	if err := db.Model(model.Node{}).Order("id asc").Find(&nodes).Error; err != nil {
		return nil, err
	}
	seen := map[string]struct{}{selfGuid: {}}
	out := make([]model.NodeSummary, 0, len(nodes))
	add := func(sum model.NodeSummary) {
		if sum.Guid == "" {
			return
		}
		if _, dup := seen[sum.Guid]; dup {
			return
		}
		seen[sum.Guid] = struct{}{}
		out = append(out, sum)
	}
	for _, n := range nodes {
		add(model.NodeSummary{
			Guid:           n.Guid,
			ParentGuid:     selfGuid,
			Name:           n.Name,
			Address:        n.Address,
			Scheme:         n.Scheme,
			Port:           n.Port,
			Status:         n.Status,
			LastHeartbeat:  n.LastHeartbeat,
			LatencyMs:      n.LatencyMs,
			PanelVersion:   n.PanelVersion,
			XrayVersion:    n.XrayVersion,
			XrayState:      n.XrayState,
			XrayError:      n.XrayError,
			Fail2banUsable: n.Fail2banUsable,
		})
	}
	for _, n := range nodes {
		for _, sum := range subNodeSummaries(n) {
			add(sum)
		}
	}
	return out, nil
}

var (
	nodeDescendantsMu    sync.RWMutex
	nodeDescendantsCache = map[int][]model.NodeSummary{}
)

// RefreshDescendants caches a direct node's published sub-nodes and persists their identities
// when they changed. Best-effort: a fetch error keeps the last good set (heartbeat job).
func (s *NodeService) RefreshDescendants(ctx context.Context, n *model.Node) {
	if n == nil {
		return
	}
	mgr := runtime.GetManager()
	if mgr == nil {
		return
	}
	rt, err := mgr.RemoteFor(n)
	if err != nil {
		return
	}
	summaries, err := rt.GetDescendants(ctx)
	if err != nil {
		return
	}
	nodeDescendantsMu.Lock()
	if len(summaries) == 0 {
		delete(nodeDescendantsCache, n.Id)
	} else {
		nodeDescendantsCache[n.Id] = summaries
	}
	nodeDescendantsMu.Unlock()
	s.saveKnownDescendants(n, summaries)
}

func (s *NodeService) saveKnownDescendants(n *model.Node, summaries []model.NodeSummary) {
	known := make(map[string]model.KnownDescendant, len(summaries))
	for _, sum := range summaries {
		if sum.Guid == "" || sum.Guid == n.Guid {
			continue
		}
		if _, dup := known[sum.Guid]; dup {
			continue
		}
		known[sum.Guid] = model.KnownDescendant{
			ParentGuid: sum.ParentGuid, Name: sum.Name, Address: sum.Address, Scheme: sum.Scheme, Port: sum.Port,
		}
	}
	if maps.Equal(known, n.KnownDescendants) {
		return
	}
	value := ""
	if len(known) > 0 {
		buf, err := json.Marshal(known)
		if err != nil {
			return
		}
		value = string(buf)
	}
	if err := database.GetDB().Model(model.Node{}).Where("id = ?", n.Id).Update("known_descendants", value).Error; err != nil {
		logger.Warning("node descendants: save for node", n.Id, "failed:", err)
		return
	}
	n.KnownDescendants = known
}

// ClearDescendants drops a node's live sub-node summaries (its probe failed); the
// persisted identities stay, so chained inbounds keep resolving to their real host.
func (s *NodeService) ClearDescendants(nodeID int) {
	nodeDescendantsMu.Lock()
	delete(nodeDescendantsCache, nodeID)
	nodeDescendantsMu.Unlock()
}

// RetainEnabledNodeDescendants drops sub-nodes learned from nodes the heartbeat no
// longer probes: disabled ones it skips, deleted ones missing from nodes.
func (s *NodeService) RetainEnabledNodeDescendants(nodes []*model.Node) {
	enabled := make(map[int]bool, len(nodes))
	for _, n := range nodes {
		enabled[n.Id] = n.Enable
	}
	nodeDescendantsMu.Lock()
	for nodeID := range nodeDescendantsCache {
		if !enabled[nodeID] {
			delete(nodeDescendantsCache, nodeID)
		}
	}
	nodeDescendantsMu.Unlock()
}

// subNodeSummaries is what direct node n reported below it: the live set when the last
// probe succeeded, else its persisted identities with status unknown.
func subNodeSummaries(n *model.Node) []model.NodeSummary {
	nodeDescendantsMu.RLock()
	live, ok := nodeDescendantsCache[n.Id]
	nodeDescendantsMu.RUnlock()
	if ok {
		return live
	}
	out := make([]model.NodeSummary, 0, len(n.KnownDescendants))
	for _, guid := range slices.Sorted(maps.Keys(n.KnownDescendants)) {
		d := n.KnownDescendants[guid]
		out = append(out, model.NodeSummary{
			Guid: guid, ParentGuid: d.ParentGuid, Name: d.Name, Address: d.Address, Scheme: d.Scheme, Port: d.Port, Status: "unknown",
		})
	}
	return out
}

func allSubNodeSummaries(nodes []*model.Node) []model.NodeSummary {
	var out []model.NodeSummary
	for _, n := range nodes {
		out = append(out, subNodeSummaries(n)...)
	}
	return out
}

// GetNodeTree returns the direct nodes plus any transitive sub-nodes learned
// from them, with per-GUID counts so each node shows only the inbounds/online
// it physically hosts (#4983). Direct nodes carry the master's own GUID as
// ParentGuid; a transitive node carries its parent node's GUID. Transitive
// nodes are read-only projections (Id == 0). Used by the Nodes page and the
// heartbeat broadcast — never for probing/syncing, which stay on ListOperational.
func (s *NodeService) GetNodeTree() ([]*model.Node, error) {
	nodes, err := s.ListOperational()
	if err != nil {
		return nodes, err
	}
	selfGuid, _ := (&SettingService{}).GetPanelGuid()
	directGuids := make(map[string]struct{}, len(nodes))
	for _, n := range nodes {
		n.ParentGuid = selfGuid
		if n.Guid != "" {
			directGuids[n.Guid] = struct{}{}
		}
	}

	seen := map[string]struct{}{selfGuid: {}}
	var transitive []*model.Node
	for _, sum := range allSubNodeSummaries(nodes) {
		if sum.Guid == "" {
			continue
		}
		if _, ok := directGuids[sum.Guid]; ok {
			continue // already shown as a direct node
		}
		if _, ok := seen[sum.Guid]; ok {
			continue
		}
		seen[sum.Guid] = struct{}{}
		transitive = append(transitive, &model.Node{
			Guid:           sum.Guid,
			ParentGuid:     sum.ParentGuid,
			Name:           sum.Name,
			Address:        sum.Address,
			Scheme:         sum.Scheme,
			Port:           sum.Port,
			Status:         sum.Status,
			LastHeartbeat:  sum.LastHeartbeat,
			LatencyMs:      sum.LatencyMs,
			PanelVersion:   sum.PanelVersion,
			XrayVersion:    sum.XrayVersion,
			XrayState:      sum.XrayState,
			XrayError:      sum.XrayError,
			Fail2banUsable: sum.Fail2banUsable,
			Transitive:     true,
		})
	}
	if len(transitive) == 0 {
		if len(nodes) > 0 {
			s.enrichDashboardStats(database.GetDB(), nodes)
		}
		return nodes, nil
	}

	if len(nodes) > 0 {
		s.populateClientCounts(database.GetDB(), nodes)
	}
	all := make([]*model.Node, 0, len(nodes)+len(transitive))
	all = append(all, nodes...)
	all = append(all, transitive...)
	s.recountByGuid(all, selfGuid)
	return all, nil
}

func (s *NodeService) GetNodeTreeView() ([]*NodeView, error) {
	nodes, err := s.GetNodeTree()
	if err != nil {
		return nil, err
	}
	views := toNodeViews(nodes)
	now := time.Now()
	for _, view := range views {
		if view.LastHeartbeat > 0 && !view.Transitive {
			view.HeartbeatAgeMillis = new(max(0, now.Sub(time.Unix(view.LastHeartbeat, 0)).Milliseconds()))
		}
	}
	return views, nil
}

// recountByGuid recomputes InboundCount/OnlineCount/DepletedCount for every node
// in the tree, keyed by the GUID that physically hosts each inbound, so a direct
// node shows only its own inbounds and each transitive node shows its own
// (#4983). In a flat topology the per-GUID and per-node-id counts coincide, so
// this only changes behaviour once a transitive node exists.
func (s *NodeService) recountByGuid(nodes []*model.Node, selfGuid string) {
	db := database.GetDB()
	type ibRow struct {
		Id             int
		NodeID         *int   `gorm:"column:node_id"`
		OriginNodeGuid string `gorm:"column:origin_node_guid"`
	}
	var ibRows []ibRow
	if err := db.Table("inbounds").Select("id, node_id, origin_node_guid").Scan(&ibRows).Error; err != nil {
		return
	}
	ambiguous := ambiguousNodeGuids(nodes, selfGuid)
	effByInbound := make(map[int]string, len(ibRows))
	inboundCountByGuid := make(map[string]int)
	for _, r := range ibRows {
		guid := r.OriginNodeGuid
		if guid == "" {
			if r.NodeID != nil {
				guid = synthNodeGuid(*r.NodeID)
			} else {
				guid = selfGuid
			}
		} else if r.NodeID != nil {
			// Origin still holds an ambiguous GUID (cloned server / master-shared,
			// not yet re-attributed): bucket under the hosting node's unique id so
			// the clones don't merge.
			if _, bad := ambiguous[guid]; bad {
				guid = synthNodeGuid(*r.NodeID)
			}
		}
		effByInbound[r.Id] = guid
		inboundCountByGuid[guid]++
	}

	// Classify by EMAIL (not the stale client_traffics.inbound_id) and bucket
	// each client under its inbound's effective attribution GUID, deduping a
	// client attached to several inbounds under the same GUID.
	depletedByGuid := make(map[string]int)
	disabledByGuid := make(map[string]int)
	activeByGuid := make(map[string]int)
	if statuses, err := s.nodeClientStatuses(); err == nil {
		seen := make(map[string]map[int]struct{})
		for _, st := range statuses {
			guid, ok := effByInbound[st.InboundID]
			if !ok {
				continue
			}
			clientsSeen := seen[guid]
			if clientsSeen == nil {
				clientsSeen = make(map[int]struct{})
				seen[guid] = clientsSeen
			}
			if _, dup := clientsSeen[st.ClientID]; dup {
				continue
			}
			clientsSeen[st.ClientID] = struct{}{}
			switch {
			case st.Depleted:
				depletedByGuid[guid]++
			case st.Disabled:
				disabledByGuid[guid]++
			default:
				activeByGuid[guid]++
			}
		}
	}

	onlineByGuid := s.onlineEmailsByGuid()
	onlineTotals := (&InboundService{}).GetNodeOnlineTotals()
	for _, n := range nodes {
		guid := effectiveNodeGuid(n, ambiguous)
		n.InboundCount = inboundCountByGuid[guid]
		n.OnlineCount = len(onlineByGuid[guid])
		// Keyed by node id, so a transitive sub-node (id 0) never has one.
		n.OnlineTotalCount = onlineTotals[n.Id]
		n.DepletedCount = depletedByGuid[guid]
		n.DisabledCount = disabledByGuid[guid]
		n.ActiveCount = activeByGuid[guid]
	}
}

// NodeAddressBook resolves the address of the node that physically runs an
// inbound, so a chained Master -> Node1 -> Node2 inbound is shared with Node2's address.
type NodeAddressBook struct {
	byID   map[int]*model.Node
	byGuid map[string]*model.Node
	nodes  []*model.Node
}

// NewNodeAddressBook indexes the direct nodes and their persisted sub-node identities.
func NewNodeAddressBook(nodes []*model.Node) *NodeAddressBook {
	b := &NodeAddressBook{
		byID:   make(map[int]*model.Node, len(nodes)),
		byGuid: make(map[string]*model.Node, len(nodes)),
		nodes:  make([]*model.Node, 0, len(nodes)),
	}
	ambiguous := make(map[string]struct{})
	for _, n := range nodes {
		if n == nil {
			continue
		}
		b.nodes = append(b.nodes, n)
		if n.Address == "" {
			continue
		}
		b.byID[n.Id] = n
		if n.Guid == "" {
			continue
		}
		if _, dup := b.byGuid[n.Guid]; dup {
			ambiguous[n.Guid] = struct{}{}
		}
		b.byGuid[n.Guid] = n
	}
	for guid := range ambiguous {
		delete(b.byGuid, guid)
	}
	slices.SortFunc(b.nodes, func(x, y *model.Node) int { return cmp.Compare(x.Id, y.Id) })
	return b
}

// HostingAddress returns the address of the node running an inbound attached to
// direct node nodeID: the node whose GUID is originGuid when known, else nodeID's own.
func (b *NodeAddressBook) HostingAddress(nodeID *int, originGuid string) string {
	if b == nil || nodeID == nil {
		return ""
	}
	direct, ok := b.byID[*nodeID]
	if !ok {
		return ""
	}
	if originGuid == "" || originGuid == direct.Guid {
		return direct.Address
	}
	if n, ok := b.byGuid[originGuid]; ok {
		return n.Address
	}
	if d := direct.KnownDescendants[originGuid]; d.Address != "" {
		return d.Address
	}
	for _, n := range b.nodes {
		if d := n.KnownDescendants[originGuid]; d.Address != "" {
			return d.Address
		}
	}
	return direct.Address
}
