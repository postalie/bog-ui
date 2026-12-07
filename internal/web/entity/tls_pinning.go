package entity

import (
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/tlspin"
)

type PinningDraftRequest struct {
	Inbound model.Inbound         `json:"inbound"`
	Request tlspin.PinningRequest `json:"request"`
}
