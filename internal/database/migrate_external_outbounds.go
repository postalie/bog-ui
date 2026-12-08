package database

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"

	"gorm.io/gorm"

	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/util/link"
)

// DefaultXrayTemplate is the built-in template the panel serves while none is stored;
// the web service sets it, since the database package cannot reach that embed.
var DefaultXrayTemplate string

// legacySquadItem reads the squad item shape from before external keys became outbounds.
type legacySquadItem struct {
	model.SquadItem
	ExternalInboundId int    `json:"externalInboundId,omitempty"`
	URI               string `json:"uri,omitempty"`
}

type legacyExternalInbound struct {
	Id     int
	Name   string
	URI    string `gorm:"column:uri"`
	Enable bool
}

// migrateExternalInboundsToOutbounds turns the external-inbound catalog and inline squad links
// into Xray template outbounds and points the squads at their tags.
func migrateExternalInboundsToOutbounds() error {
	return db.Transaction(func(tx *gorm.DB) error {
		var catalog []legacyExternalInbound
		if tx.Migrator().HasTable("external_inbounds") {
			if err := tx.Table("external_inbounds").Find(&catalog).Error; err != nil {
				return err
			}
		}
		var squads []struct {
			Id    int
			Items string
		}
		if err := tx.Table("squads").Select("id", "items").Find(&squads).Error; err != nil {
			return err
		}

		var template map[string]any
		var setting model.Setting
		err := tx.Where("key = ?", "xrayTemplateConfig").First(&setting).Error
		hasTemplate := err == nil
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		source := setting.Value
		if !hasTemplate {
			source = DefaultXrayTemplate
		}
		if source != "" {
			if err := json.Unmarshal([]byte(source), &template); err != nil {
				return fmt.Errorf("xray template: %w", err)
			}
		}
		outbounds, _ := template["outbounds"].([]any)
		taken := map[string]bool{}
		for _, raw := range outbounds {
			if ob, ok := raw.(map[string]any); ok {
				if tag, _ := ob["tag"].(string); tag != "" {
					taken[tag] = true
				}
			}
		}
		addOutbound := func(uri, name string, fallback int) string {
			parsed, err := link.ParseLink(uri)
			if err != nil || parsed == nil || parsed.Outbound == nil {
				return ""
			}
			base := link.SuggestTag("ext", name, fallback)
			tag := base
			for n := 2; taken[tag]; n++ {
				tag = fmt.Sprintf("%s-%d", base, n)
			}
			taken[tag] = true
			ob := map[string]any(parsed.Outbound)
			ob["tag"] = tag
			outbounds = append(outbounds, ob)
			return tag
		}

		catalogTags := map[int]string{}
		for _, ext := range catalog {
			if tag := addOutbound(ext.URI, ext.Name, ext.Id); tag != "" && ext.Enable {
				catalogTags[ext.Id] = tag
			}
		}
		inline := 0
		for _, squad := range squads {
			var items []legacySquadItem
			if err := json.Unmarshal([]byte(squad.Items), &items); err != nil {
				return fmt.Errorf("squad %d items: %w", squad.Id, err)
			}
			changed, dropped := false, map[int]bool{}
			for i := range items {
				item := &items[i]
				if item.Type != model.SquadItemExternal {
					continue
				}
				changed = true
				if item.ExternalInboundId > 0 {
					item.OutboundTag = catalogTags[item.ExternalInboundId]
				} else if item.URI != "" {
					inline++
					item.OutboundTag = addOutbound(item.URI, item.Remark, 1000+inline)
				}
				if item.OutboundTag == "" {
					dropped[item.InboundId] = true
				}
			}
			if !changed {
				continue
			}
			kept := make([]model.SquadItem, 0, len(items))
			for _, item := range items {
				next := item.SquadItem
				switch {
				case item.Type == model.SquadItemExternal && dropped[item.InboundId]:
					continue
				case item.Type == model.SquadItemRoute && item.Target == "key" && dropped[item.InboundId]:
					continue
				case item.Type == model.SquadItemBalancer:
					next.InboundIds = slices.DeleteFunc(slices.Clone(next.InboundIds), func(id int) bool { return dropped[id] })
					for id := range dropped {
						delete(next.Costs, strconv.Itoa(id))
					}
					if len(next.InboundIds) == 0 {
						continue
					}
				}
				kept = append(kept, next)
			}
			encoded, err := json.Marshal(kept)
			if err != nil {
				return err
			}
			if err := tx.Table("squads").Where("id = ?", squad.Id).Update("items", string(encoded)).Error; err != nil {
				return err
			}
		}

		if len(catalog) > 0 || inline > 0 {
			if template == nil {
				return errors.New("no xray template to move the external keys into")
			}
			template["outbounds"] = outbounds
			encoded, err := json.MarshalIndent(template, "", "  ")
			if err != nil {
				return err
			}
			if hasTemplate {
				err = tx.Model(&model.Setting{}).Where("key = ?", "xrayTemplateConfig").Update("value", string(encoded)).Error
			} else {
				err = tx.Create(&model.Setting{Key: "xrayTemplateConfig", Value: string(encoded)}).Error
			}
			if err != nil {
				return err
			}
		}
		if tx.Migrator().HasTable("external_inbounds") {
			if err := tx.Migrator().DropTable("external_inbounds"); err != nil {
				return err
			}
		}
		return tx.Create(&model.HistoryOfSeeders{SeederName: "ExternalInboundsToOutbounds"}).Error
	})
}
