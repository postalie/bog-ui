package service

import (
	"fmt"
	"net/url"
	"strconv"
	"strings"

	"gorm.io/gorm"

	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/util/link"
)

type ExternalInboundService struct{}

func (s *ExternalInboundService) List() ([]model.ExternalInbound, error) {
	items := []model.ExternalInbound{}
	err := database.GetDB().Order("name, id").Find(&items).Error
	return items, err
}

func (s *ExternalInboundService) Save(id int, inbound model.ExternalInbound) (*model.ExternalInbound, error) {
	inbound.Name = strings.TrimSpace(inbound.Name)
	inbound.URI = strings.TrimSpace(inbound.URI)
	if inbound.Name == "" || len([]rune(inbound.Name)) > 256 {
		return nil, fmt.Errorf("external inbound name is required (max 256 characters)")
	}
	if err := validateExternalVLESSLink(inbound.URI); err != nil {
		return nil, err
	}
	inbound.Id = id
	defer InvalidateSubData()
	err := database.GetDB().Transaction(func(tx *gorm.DB) error {
		if id == 0 {
			return tx.Create(&inbound).Error
		}
		var current model.ExternalInbound
		if err := tx.First(&current, id).Error; err != nil {
			return err
		}
		return tx.Save(&inbound).Error
	})
	return &inbound, err
}

func (s *ExternalInboundService) Delete(id int) error {
	defer InvalidateSubData()
	return database.GetDB().Transaction(func(tx *gorm.DB) error {
		var current model.ExternalInbound
		if err := tx.First(&current, id).Error; err != nil {
			return err
		}
		var squads []model.Squad
		if err := tx.Find(&squads).Error; err != nil {
			return err
		}
		for _, squad := range squads {
			for _, item := range squad.Items {
				if item.Type == model.SquadItemExternal && item.ExternalInboundId == id {
					return fmt.Errorf("external inbound is used by squad %q; remove it from the squad first", squad.Name)
				}
			}
		}
		return tx.Delete(&current).Error
	})
}

func validateExternalVLESSLink(uri string) error {
	if len(uri) > 8192 || !strings.HasPrefix(uri, "vless://") {
		return fmt.Errorf("external inbound requires a VLESS share link (max 8192 bytes)")
	}
	endpoint, err := url.Parse(uri)
	if err != nil || endpoint.User == nil || endpoint.User.Username() == "" || endpoint.Hostname() == "" || strings.ContainsAny(endpoint.Hostname(), " \t\r\n") {
		return fmt.Errorf("external VLESS link requires a key, server address and port")
	}
	port, err := strconv.Atoi(endpoint.Port())
	_, hasPassword := endpoint.User.Password()
	if err != nil || port < 1 || port > 65535 || hasPassword {
		return fmt.Errorf("invalid external VLESS server port or credentials")
	}
	parsed, err := link.ParseLink(uri)
	if err != nil || parsed == nil {
		return fmt.Errorf("invalid external VLESS share link")
	}
	return nil
}
