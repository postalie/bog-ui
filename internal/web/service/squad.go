package service

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/netip"
	"regexp"
	"slices"
	"strings"

	"gorm.io/gorm"

	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/util/common"
	"github.com/mhsanaei/3x-ui/v3/internal/util/random"
)

const squadNameMaxLen = 64

var squadBalancerStrategies = map[string]struct{}{
	"leastLoad":  {},
	"leastPing":  {},
	"random":     {},
	"roundRobin": {},
}

// squadKeyProtocols are the protocols a subscription can hand out, so the ones a key may use.
var squadKeyProtocols = map[model.Protocol]struct{}{
	model.VMESS: {}, model.VLESS: {}, model.Trojan: {}, model.Shadowsocks: {}, model.Hysteria: {},
	model.WireGuard: {}, model.AmneziaWG: {}, model.MTProto: {}, model.TUIC: {}, model.MASQUE: {},
}

// SquadService manages squads. A member's keys always equal its squad's: every write that
// changes either side reconciles the client_inbounds links through ClientService.
type SquadService struct {
	clientService ClientService
}

func (s *SquadService) List() ([]*model.Squad, error) {
	var squads []*model.Squad
	if err := database.GetDB().Order("name asc").Find(&squads).Error; err != nil {
		return nil, err
	}
	var counts []struct {
		SquadId int
		Count   int
	}
	if err := database.GetDB().Model(&model.ClientRecord{}).
		Select("squad_id, count(*) as count").Where("squad_id > 0").
		Group("squad_id").Scan(&counts).Error; err != nil {
		return nil, err
	}
	byId := make(map[int]int, len(counts))
	for _, c := range counts {
		byId[c.SquadId] = c.Count
	}
	for _, squad := range squads {
		squad.Members = byId[squad.Id]
	}
	return squads, nil
}

func (s *SquadService) Get(id int) (*model.Squad, error) {
	var squad model.Squad
	if err := database.GetDB().First(&squad, id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, common.NewErrorf("squad %d not found", id)
		}
		return nil, err
	}
	var members int64
	if err := database.GetDB().Model(&model.ClientRecord{}).
		Where("squad_id = ?", id).Count(&members).Error; err != nil {
		return nil, err
	}
	squad.Members = int(members)
	return &squad, nil
}

func (s *SquadService) validate(squad *model.Squad) error {
	squad.Name = strings.TrimSpace(squad.Name)
	if squad.Name == "" {
		return common.NewError("squad name is required")
	}
	if len([]rune(squad.Name)) > squadNameMaxLen {
		return common.NewErrorf("squad name too long (max %d)", squadNameMaxLen)
	}
	switch squad.SubFormat {
	case "":
		squad.SubFormat = model.SquadFormatLinks
	case model.SquadFormatLinks, model.SquadFormatJSON:
	default:
		return common.NewErrorf("invalid squad subscription format %q", squad.SubFormat)
	}
	if err := validateSquadSettings(&squad.Settings, squad.SubFormat); err != nil {
		return err
	}
	// keys are what balancers and key routes can name: externals and inbounds with their own config.
	keys := make(map[int]struct{})
	picked := make(map[string]struct{})
	var outbounds map[string]map[string]any
	for i := range squad.Items {
		item := &squad.Items[i]
		if item.Type == model.SquadItemExternal {
			// External keys sit at negative ids so balancers and routes can name them like inbounds.
			if item.InboundId >= 0 || item.InboundId < -1000000000 {
				return common.NewError("external key IDs must be negative")
			}
			if _, duplicate := keys[item.InboundId]; duplicate {
				return common.NewError("duplicate external key ID")
			}
			item.OutboundTag = strings.TrimSpace(item.OutboundTag)
			if outbounds == nil {
				var err error
				if outbounds, err = (&SettingService{}).TemplateOutbounds(); err != nil {
					return err
				}
			}
			if err := CheckSquadOutbound(outbounds[item.OutboundTag], item.OutboundTag, squad.SubFormat); err != nil {
				return err
			}
			item.Remark = strings.TrimSpace(item.Remark)
			*item = model.SquadItem{Type: model.SquadItemExternal, InboundId: item.InboundId, OutboundTag: item.OutboundTag, Remark: item.Remark, Template: item.Template}
			keys[item.InboundId] = struct{}{}
			picked[item.SlotRef()] = struct{}{}
			continue
		}
		if item.Type != model.SquadItemInbound {
			continue
		}
		if _, dup := picked[item.SlotRef()]; dup {
			return common.NewErrorf("inbound %d: the same config is listed twice", item.InboundId)
		}
		if err := checkSquadConfig(item.InboundId, item.Route); err != nil {
			return err
		}
		remark, err := squadConfigName(item.Remark)
		if err != nil {
			return err
		}
		if item.Route == 0 {
			keys[item.InboundId] = struct{}{}
		}
		*item = model.SquadItem{Type: model.SquadItemInbound, InboundId: item.InboundId, Route: item.Route, Remark: remark, Template: item.Template}
		picked[item.SlotRef()] = struct{}{}
	}
	if len(picked) == 0 {
		return common.NewError("a squad needs at least one key")
	}
	slots, err := assignSquadSlots(squad)
	if err != nil {
		return err
	}
	for i := range squad.Items {
		item := &squad.Items[i]
		switch item.Type {
		case model.SquadItemInbound:
		case model.SquadItemExternal:
		case model.SquadItemRoute:
			if squad.SubFormat != model.SquadFormatJSON {
				return common.NewError("client routing requires JSON subscriptions")
			}
			if item.Target != "direct" && item.Target != "block" && item.Target != "key" {
				return common.NewError("route target must be direct, block or key")
			}
			if item.Target == "key" {
				if _, ok := keys[item.InboundId]; !ok {
					return common.NewError("route target is not a squad key")
				}
			}
			if item.Scope, err = validRouteScope(item.Scope, slots); err != nil {
				return err
			}
			item.Template, item.Ref = "", ""
			if total := len(item.Domains) + len(item.IPs); total == 0 || total > 1024 {
				return common.NewError("a client route requires 1–1024 domain or IP matchers")
			}
			for _, ip := range item.IPs {
				if !validRouteIP(ip) {
					return common.NewErrorf("invalid IP matcher %q", ip)
				}
			}
			for _, domain := range item.Domains {
				if strings.TrimSpace(domain) != domain || domain == "" || len(domain) > 512 || strings.ContainsAny(domain, "\r\n\t ") {
					return common.NewError("invalid domain matcher")
				}
				if strings.HasPrefix(domain, "regexp:") {
					if _, err := regexp.Compile(strings.TrimPrefix(domain, "regexp:")); err != nil {
						return common.NewError("invalid domain regular expression")
					}
				}
			}
		case model.SquadItemBalancer:
			// Only an Xray JSON config can carry a balancer; share links have no place for one.
			if squad.SubFormat != model.SquadFormatJSON {
				return common.NewError("balancers need the JSON subscription format")
			}
			if err := validateSquadBalancer(item, picked); err != nil {
				return err
			}
		default:
			return common.NewErrorf("unknown squad item type %q", item.Type)
		}
	}
	squad.OrderLineup()
	return nil
}

// checkSquadConfig refuses a config a squad cannot hand out: a missing inbound, one without
// clients, or a UUID route the inbound does not have.
func checkSquadConfig(id, route int) error {
	var inbound model.Inbound
	if err := database.GetDB().Select("id", "protocol", "route_variants").First(&inbound, id).Error; err != nil {
		return common.NewErrorf("inbound %d not found", id)
	}
	if _, ok := squadKeyProtocols[inbound.Protocol]; !ok {
		return common.NewErrorf("inbound %d (%s) has no clients to hand out", id, inbound.Protocol)
	}
	if route != 0 && !slices.ContainsFunc(inbound.RouteVariantList(), func(v model.RouteVariant) bool { return v.Route == route }) {
		return common.NewErrorf("inbound %d has no UUID route %04x", id, route)
	}
	return nil
}

var squadHeaderNameRe = regexp.MustCompile(`^[A-Za-z0-9._-]{1,64}$`)

// squadConfigName is a key's own name for its config: one line of at most a route name's length.
func squadConfigName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if len([]rune(name)) > model.MaxRouteVariantNameLen {
		return "", common.NewErrorf("config name too long (max %d)", model.MaxRouteVariantNameLen)
	}
	if strings.ContainsAny(name, "\r\n") {
		return "", common.NewError("config name must be one line")
	}
	return name, nil
}

// validateSquadSettings normalises a squad's overrides and rejects values no client could use.
func validateSquadSettings(st *model.SquadSettings, format string) error {
	st.Title = strings.TrimSpace(st.Title)
	st.SupportURL = strings.TrimSpace(st.SupportURL)
	st.ProfileURL = strings.TrimSpace(st.ProfileURL)
	st.Announce = strings.TrimSpace(st.Announce)
	for _, u := range []string{st.SupportURL, st.ProfileURL} {
		if u != "" && !strings.HasPrefix(u, "https://") && !strings.HasPrefix(u, "http://") && !strings.HasPrefix(u, "tg://") {
			return common.NewErrorf("squad link %q must start with https://, http:// or tg://", u)
		}
	}
	if st.UpdateHours < 0 || st.UpdateHours > 8760 {
		return common.NewError("squad update interval must be 0-8760 hours")
	}
	if st.DeviceLimit < 0 || st.DeviceLimit > 1000 {
		return common.NewError("squad device limit must be 0-1000")
	}
	headers := st.Headers[:0]
	for _, h := range st.Headers {
		h.Name, h.Value = strings.TrimSpace(h.Name), strings.TrimSpace(h.Value)
		if h.Name == "" && h.Value == "" {
			continue
		}
		if !squadHeaderNameRe.MatchString(h.Name) {
			return common.NewErrorf("header name %q: use letters, digits and - _ .", h.Name)
		}
		for _, r := range h.Value {
			if r < 0x20 || r > 0x7e {
				return common.NewErrorf("header %s: value must be printable ASCII", h.Name)
			}
		}
		headers = append(headers, h)
	}
	st.Headers = headers
	for key, value := range st.StatusTemplates {
		if !slices.Contains(model.SquadStatusKeys, key) {
			return common.NewErrorf("unknown squad status %q", key)
		}
		if value = strings.TrimSpace(value); value == "" {
			delete(st.StatusTemplates, key)
		} else {
			st.StatusTemplates[key] = value
		}
	}
	if err := validateSquadTemplates(st, format); err != nil {
		return err
	}
	if st.JsonTemplate = strings.TrimSpace(st.JsonTemplate); st.JsonTemplate != "" {
		if format != model.SquadFormatJSON {
			return common.NewError("a client JSON template needs a JSON squad")
		}
		var template map[string]any
		if err := json.Unmarshal([]byte(st.JsonTemplate), &template); err != nil || template == nil {
			return common.NewError("client JSON template must be a JSON object")
		}
	}
	return nil
}

var squadTemplateIdRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,32}$`)

// assignSquadSlots gives every balancer a Ref, checks each key's and balancer's template, and
// returns the SlotRefs routes may scope to.
func assignSquadSlots(squad *model.Squad) (map[string]struct{}, error) {
	templates := make(map[string]struct{}, len(squad.Settings.Templates))
	for _, template := range squad.Settings.Templates {
		templates[template.Id] = struct{}{}
	}
	slots := make(map[string]struct{})
	for i := range squad.Items {
		item := &squad.Items[i]
		if item.Type == model.SquadItemRoute {
			continue
		}
		if item.Type == model.SquadItemBalancer {
			if item.Ref = strings.TrimSpace(item.Ref); item.Ref == "" {
				item.Ref = "b" + random.NumLower(8)
			}
			if !squadTemplateIdRe.MatchString(item.Ref) {
				return nil, common.NewErrorf("invalid balancer ref %q", item.Ref)
			}
		}
		if item.Template != "" {
			if _, ok := templates[item.Template]; !ok {
				return nil, common.NewErrorf("squad template %q does not exist", item.Template)
			}
		}
		ref := item.SlotRef()
		if _, dup := slots[ref]; dup {
			return nil, common.NewErrorf("squad slot %s is listed twice", ref)
		}
		slots[ref] = struct{}{}
	}
	return slots, nil
}

func validRouteScope(scope []string, slots map[string]struct{}) ([]string, error) {
	out := make([]string, 0, len(scope))
	for _, ref := range scope {
		if _, ok := slots[ref]; !ok {
			return nil, common.NewErrorf("route scope %q is not a config of this squad", ref)
		}
		if !slices.Contains(out, ref) {
			out = append(out, ref)
		}
	}
	if len(out) == 0 {
		return nil, nil
	}
	return out, nil
}

// validRouteIP accepts what an Xray rule's ip list takes: an address, a CIDR, geoip: or ext:.
func validRouteIP(value string) bool {
	if strings.TrimSpace(value) != value || value == "" || len(value) > 512 {
		return false
	}
	for _, prefix := range []string{"geoip:", "ext:"} {
		if rest, ok := strings.CutPrefix(value, prefix); ok {
			return rest != "" && !strings.ContainsAny(rest, " \t\r\n")
		}
	}
	if _, err := netip.ParsePrefix(value); err == nil {
		return true
	}
	_, err := netip.ParseAddr(value)
	return err == nil
}

func validateSquadTemplates(st *model.SquadSettings, format string) error {
	if len(st.Templates) > 0 && format != model.SquadFormatJSON {
		return common.NewError("named client templates need a JSON squad")
	}
	if len(st.Templates) > 64 {
		return common.NewError("a squad holds at most 64 named templates")
	}
	seen := make(map[string]struct{}, len(st.Templates))
	for i := range st.Templates {
		template := &st.Templates[i]
		template.Name = strings.TrimSpace(template.Name)
		template.Json = strings.TrimSpace(template.Json)
		if !squadTemplateIdRe.MatchString(template.Id) {
			return common.NewErrorf("invalid template id %q", template.Id)
		}
		if _, dup := seen[template.Id]; dup {
			return common.NewErrorf("template id %q is used twice", template.Id)
		}
		seen[template.Id] = struct{}{}
		if template.Name == "" || len([]rune(template.Name)) > 64 {
			return common.NewError("a template name needs 1-64 characters")
		}
		var parsed map[string]any
		if err := json.Unmarshal([]byte(template.Json), &parsed); err != nil || parsed == nil {
			return common.NewErrorf("template %q must be a JSON object", template.Name)
		}
	}
	return nil
}

func validateSquadBalancer(item *model.SquadItem, keys map[string]struct{}) error {
	item.InboundId = 0
	item.Remark = strings.TrimSpace(item.Remark)
	if item.Remark == "" {
		return common.NewError("balancer name is required")
	}
	if len(item.Remark) > 256 {
		return common.NewError("balancer name too long (max 256)")
	}
	if item.Strategy == "" {
		item.Strategy = "random"
	}
	if _, ok := squadBalancerStrategies[item.Strategy]; !ok {
		return common.NewErrorf("invalid balancer strategy %q", item.Strategy)
	}
	item.NormalizeBalancerMembers()
	members := make([]string, 0, len(item.Members))
	for _, ref := range item.Members {
		if !slices.Contains(members, ref) {
			members = append(members, ref)
		}
	}
	item.Members = members
	if len(item.Members) == 0 {
		return common.NewErrorf("balancer %q needs at least one key", item.Remark)
	}
	// A member may also be a config of any inbound: the balancer then carries it alone.
	for _, ref := range item.Members {
		if _, ok := keys[ref]; ok {
			continue
		}
		id, route, ok := model.ParseKeySlot(ref)
		if !ok || id <= 0 {
			return common.NewErrorf("balancer %q uses %s, which is not a key of this squad", item.Remark, ref)
		}
		if err := checkSquadConfig(id, route); err != nil {
			return common.NewErrorf("balancer %q: %v", item.Remark, err)
		}
	}
	if item.Strategy != "leastLoad" {
		item.Costs = nil
		return nil
	}
	for id, cost := range item.Costs {
		if !slices.Contains(item.Members, id) {
			delete(item.Costs, id)
			continue
		}
		// xray decodes costs as float32; anything outside that range makes it reject the config.
		if cost <= 0 || cost > math.MaxFloat32 || cost < math.SmallestNonzeroFloat32 {
			return common.NewErrorf("balancer %q: cost must be a positive number", item.Remark)
		}
	}
	if len(item.Costs) == 0 {
		item.Costs = nil
	}
	return nil
}

func (s *SquadService) Create(squad *model.Squad) (*model.Squad, error) {
	squad.Id = 0
	if err := s.validate(squad); err != nil {
		return nil, err
	}
	if err := database.GetDB().Create(squad).Error; err != nil {
		return nil, squadWriteError(err, squad.Name)
	}
	return squad, nil
}

// Update stores the squad and brings every member's keys in line with it.
func (s *SquadService) Update(inboundSvc *InboundService, id int, squad *model.Squad) (*model.Squad, bool, error) {
	if err := s.validate(squad); err != nil {
		return nil, false, err
	}
	current, err := s.Get(id)
	if err != nil {
		return nil, false, err
	}
	current.Name = squad.Name
	current.SubFormat = squad.SubFormat
	current.Items = squad.Items
	current.Settings = squad.Settings
	if err := database.GetDB().Save(current).Error; err != nil {
		return nil, false, squadWriteError(err, squad.Name)
	}
	defer InvalidateSubData()
	emails, err := squadMemberEmails(id)
	if err != nil {
		return current, false, err
	}
	needRestart, err := s.reconcile(inboundSvc, emails, current.KeyIds())
	return current, needRestart, err
}

// Delete refuses a squad that still has members: their keys would lose their owner silently.
func (s *SquadService) Delete(id int) error {
	var members int64
	if err := database.GetDB().Model(&model.ClientRecord{}).Where("squad_id = ?", id).Count(&members).Error; err != nil {
		return err
	}
	if members > 0 {
		return common.NewErrorf("squad still has %d client(s); move them to another squad first", members)
	}
	res := database.GetDB().Delete(&model.Squad{}, id)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return common.NewErrorf("squad %d not found", id)
	}
	return nil
}

// Assign moves clients into a squad (0 leaves them on their current keys, picked by hand
// from then on) and gives each exactly the squad's keys.
func (s *SquadService) Assign(inboundSvc *InboundService, emails []string, squadId int) (bool, error) {
	if len(emails) == 0 {
		return false, nil
	}
	var squad *model.Squad
	if squadId > 0 {
		var err error
		if squad, err = s.Get(squadId); err != nil {
			return false, err
		}
	}
	for _, email := range emails {
		if _, err := s.clientService.GetRecordByEmail(nil, email); err != nil {
			return false, fmt.Errorf("%s: %w", email, err)
		}
	}
	if err := database.GetDB().Model(&model.ClientRecord{}).Where("email IN ?", emails).
		Update("squad_id", squadId).Error; err != nil {
		return false, err
	}
	defer InvalidateSubData()
	if squad == nil {
		return false, nil
	}
	return s.reconcile(inboundSvc, emails, squad.KeyIds())
}

// reconcile detaches every key outside target and attaches the missing ones.
func (s *SquadService) reconcile(inboundSvc *InboundService, emails []string, target []int) (bool, error) {
	if len(emails) == 0 {
		return false, nil
	}
	var extra []int
	err := database.GetDB().Model(&model.ClientInbound{}).
		Joins("JOIN clients ON clients.id = client_inbounds.client_id").
		Where("clients.email IN ?", emails).
		Distinct().Pluck("client_inbounds.inbound_id", &extra).Error
	if err != nil {
		return false, err
	}
	extra = slices.DeleteFunc(extra, func(id int) bool { return slices.Contains(target, id) })
	needRestart := false
	var problems []string
	if len(extra) > 0 {
		detached, nr, err := s.clientService.BulkDetach(inboundSvc, emails, extra)
		if err != nil {
			return nr, err
		}
		needRestart = nr
		problems = append(problems, detached.Errors...)
	}
	attached, nr, err := s.clientService.BulkAttach(inboundSvc, emails, target)
	needRestart = needRestart || nr
	if err != nil {
		return needRestart, err
	}
	problems = append(problems, attached.Errors...)
	if len(problems) > 0 {
		return needRestart, common.NewError(strings.Join(problems, "; "))
	}
	return needRestart, nil
}

// dropInboundFromSquads removes a deleted inbound from every squad's keys and balancers;
// SQLite reuses freed ids, so a stale one would later hand members an unrelated inbound.
func dropInboundFromSquads(tx *gorm.DB, id int) error {
	var squads []model.Squad
	if err := tx.Find(&squads).Error; err != nil {
		return err
	}
	keyOfInbound := func(ref string) bool {
		inbound, ok := model.SlotInboundId(ref)
		return ok && inbound == id
	}
	for i := range squads {
		changed := false
		var dropped []string
		items := squads[i].Items[:0]
		for _, item := range squads[i].Items {
			switch {
			case item.Type == model.SquadItemRoute && item.Target == "key" && item.InboundId == id:
				changed = true
				continue
			case item.Type == model.SquadItemInbound && item.InboundId == id:
				changed = true
				dropped = append(dropped, item.SlotRef())
				continue
			case item.Type == model.SquadItemBalancer && slices.ContainsFunc(item.Members, keyOfInbound):
				changed = true
				for _, ref := range item.Members {
					if keyOfInbound(ref) {
						delete(item.Costs, ref)
					}
				}
				item.Members = slices.DeleteFunc(item.Members, keyOfInbound)
				if len(item.Members) == 0 {
					dropped = append(dropped, item.SlotRef())
					continue
				}
			}
			items = append(items, item)
		}
		if !changed {
			continue
		}
		squads[i].Items = items
		for _, ref := range dropped {
			squads[i].DropSlotRef(ref)
		}
		if err := tx.Save(&squads[i]).Error; err != nil {
			return err
		}
	}
	return nil
}

// applyPayloadSquad replaces a create payload's keys with its squad's.
func applyPayloadSquad(payload *ClientCreatePayload) error {
	if payload.SquadId <= 0 {
		payload.SquadId = 0
		return nil
	}
	var squad model.Squad
	if err := database.GetDB().First(&squad, payload.SquadId).Error; err != nil {
		return common.NewErrorf("squad %d not found", payload.SquadId)
	}
	payload.InboundIds = squad.KeyIds()
	return nil
}

func setClientSquad(email string, squadId int) error {
	if squadId <= 0 {
		return nil
	}
	return database.GetDB().Model(&model.ClientRecord{}).Where("email = ?", email).
		Update("squad_id", squadId).Error
}

func saveExternalSquadClient(client model.Client, squadID int) error {
	return runSerializedTx(func(tx *gorm.DB) error {
		var current model.ClientRecord
		err := tx.Where("email = ?", client.Email).First(&current).Error
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		incoming := client.ToRecord()
		if current.Id == 0 {
			current = *incoming
		} else {
			if current.SubID != client.SubID {
				return common.NewError("email already in use:", client.Email)
			}
			applyClientRecordMerge(&current, incoming)
		}
		current.SquadId = squadID
		if err := tx.Save(&current).Error; err != nil {
			return err
		}
		return tx.Model(&current).UpdateColumn("enable", client.Enable).Error
	})
}

func squadMemberEmails(id int) ([]string, error) {
	var emails []string
	err := database.GetDB().Model(&model.ClientRecord{}).Where("squad_id = ?", id).Pluck("email", &emails).Error
	return emails, err
}

func squadWriteError(err error, name string) error {
	if strings.Contains(strings.ToLower(err.Error()), "unique") {
		return common.NewErrorf("squad name %q is already taken", name)
	}
	return err
}

// SquadMember is a client of a squad by email and subscription id.
type SquadMember struct {
	Email string
	SubId string
}

// Members lists a squad's clients in creation order, at most limit of them.
func (s *SquadService) Members(id, limit int) ([]SquadMember, error) {
	var members []SquadMember
	err := database.GetDB().Model(&model.ClientRecord{}).
		Select("email", "sub_id").
		Where("squad_id = ?", id).
		Order("id").
		Limit(limit).
		Scan(&members).Error
	return members, err
}
