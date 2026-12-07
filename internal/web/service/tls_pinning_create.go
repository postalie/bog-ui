package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/tlspin"
	"github.com/mhsanaei/3x-ui/v3/internal/web/entity"
	"github.com/mhsanaei/3x-ui/v3/internal/web/runtime"

	"gorm.io/gorm"
)

func (s *InboundService) CreateTLSFingerprint(ctx context.Context, payload entity.PinningDraftRequest, userID int) (tlspin.PinningState, error) {
	ReportDeploymentPhase(ctx, "validating")
	tlsPinningLock.Lock()
	defer tlsPinningLock.Unlock()
	ib := payload.Inbound
	request := payload.Request
	if err := normalizePinningAddress(&request); err != nil {
		return tlspin.PinningState{}, err
	}
	payload.Request = request
	if ib.Id != 0 || ib.Port <= 0 || request.Renew {
		return tlspin.PinningState{}, errors.New("invalid new inbound request")
	}
	if ib.NodeID != nil && *ib.NodeID == 0 {
		ib.NodeID = nil
	}
	var stream, settings map[string]any
	if json.Unmarshal([]byte(ib.StreamSettings), &stream) != nil || stream["security"] != "tls" {
		return tlspin.PinningState{}, errors.New("new fingerprint inbound requires TLS security")
	}
	if err := validatePinningTLSHints(stream); err != nil {
		return tlspin.PinningState{}, err
	}
	validation := ib
	validation.Enable = true
	if err := validatePinningRequest(&validation, request); err != nil {
		return tlspin.PinningState{}, err
	}
	nginx := ib.Listen == "127.0.0.1" && childMap(stream, "sockopt")["acceptProxyProtocol"] == true
	if proxies, _ := stream["externalProxy"].([]any); len(proxies) != 0 {
		proxy, _ := proxies[0].(map[string]any)
		nginx = nginx && proxy["port"] == float64(443)
	} else {
		nginx = false
	}
	if (request.Mode == "nginx") != nginx {
		return tlspin.PinningState{}, errors.New("connection mode must match the listener/nginx settings in Basics")
	}
	if json.Unmarshal([]byte(ib.Settings), &settings) != nil || settings == nil {
		return tlspin.PinningState{}, errors.New("invalid inbound protocol settings")
	}
	if clients, _ := settings["clients"].([]any); len(clients) != 0 {
		return tlspin.PinningState{}, errors.New("the TLS wizard does not create users; attach existing users after creating this inbound")
	}
	if ib.Tag != "" {
		var existing model.Inbound
		query := database.GetDB().Where("tag = ?", ib.Tag).First(&existing)
		if query.Error == nil {
			sameNode := existing.NodeID == nil && ib.NodeID == nil || existing.NodeID != nil && ib.NodeID != nil && *existing.NodeID == *ib.NodeID
			if !sameNode || existing.Protocol != ib.Protocol || existing.Port != ib.Port || existing.Listen != ib.Listen {
				return tlspin.PinningState{}, errors.New("inbound tag is already in use")
			}
			state, err := s.TLSFingerprintState(ctx, existing.Id)
			if err != nil || state.Certificate == nil || state.SNI != request.SNI || state.Address != request.Address || state.Port != request.Port || state.Name != request.Name || state.Days != request.Days {
				return state, errors.New("inbound already exists; edit it instead of creating another")
			}
			ReportDeploymentPhase(ctx, state.Status)
			return state, nil
		}
		if !errors.Is(query.Error, gorm.ErrRecordNotFound) {
			return tlspin.PinningState{}, query.Error
		}
	}
	ib.UserId = userID
	if ib.NodeID != nil {
		mutation := nodeInboundMutationLock(*ib.NodeID)
		mutation.Lock()
		defer mutation.Unlock()
		rt, err := s.runtimeFor(&ib)
		if err != nil {
			return tlspin.PinningState{}, err
		}
		remote, ok := rt.(*runtime.Remote)
		if !ok {
			return tlspin.PinningState{}, errors.New("selected node is unavailable")
		}
		payload.Inbound = ib
		physical, err := remote.CreateTLSFingerprint(ctx, payload, func(phase string) { ReportDeploymentPhase(ctx, phase) })
		if err != nil {
			return physical, err
		}
		if physical.Certificate == nil {
			ReportDeploymentPhase(ctx, "intervention_required")
			return physical, errors.New("node did not return its certificate reference")
		}
		var mirrored []model.Inbound
		if err := database.GetDB().Where("node_id = ? AND port = ? AND protocol = ? AND listen = ?", *ib.NodeID, ib.Port, ib.Protocol, ib.Listen).Find(&mirrored).Error; err != nil {
			return physical, err
		}
		for i := range mirrored {
			state, stateErr := s.TLSFingerprintState(ctx, mirrored[i].Id)
			if stateErr == nil && state.Certificate != nil && state.Certificate.ID == physical.Certificate.ID {
				return state, nil
			}
		}
		prepared, err := pinningInbound(&ib, request, *physical.Certificate, physical.Status)
		if err != nil {
			return physical, fmt.Errorf("node created inbound %s; master needs intervention: %w", physical.Tag, err)
		}
		created, _, err := s.AddInbound(prepared)
		if err != nil {
			ReportDeploymentPhase(ctx, "intervention_required")
			return physical, fmt.Errorf("node created inbound %s; master could not store it, intervention required: %w", physical.Tag, err)
		}
		return s.TLSFingerprintState(ctx, created.Id)
	}
	if err := pinningTransportAvailable(&ib); err != nil {
		return tlspin.PinningState{}, err
	}
	certificate, err := tlspin.StageDraft(managedTLSRoot(), request.Name, request.Days)
	if err != nil {
		return tlspin.PinningState{}, err
	}
	prepared, err := pinningInbound(&ib, request, certificate.PublicCertificate, "prepared")
	if err != nil {
		return tlspin.PinningState{}, err
	}
	wantedEnable := ib.Enable
	prepared.Enable = false
	created, _, err := s.AddInbound(prepared)
	if err != nil {
		return tlspin.PinningState{}, err
	}
	var nginxBefore map[string][]byte
	nginxChanged := false
	cleanup := func(cause error) (tlspin.PinningState, error) {
		_, deleteErr := s.DelInbound(created.Id)
		coreErr := (&XrayService{}).RestartXray(false)
		var nginxErr error
		if nginxChanged {
			nginxErr = applyNginxFiles(context.Background(), nginxBefore)
		}
		if recoveryErr := errors.Join(deleteErr, coreErr, nginxErr); recoveryErr != nil {
			ReportDeploymentPhase(ctx, "intervention_required")
			return tlspin.PinningState{}, fmt.Errorf("creation failed (%w); cleanup incomplete: %w", cause, recoveryErr)
		}
		ReportDeploymentPhase(ctx, "rolled_back")
		return tlspin.PinningState{}, fmt.Errorf("creation failed; new inbound removed: %w", cause)
	}
	certificate, err = tlspin.BindDraft(managedTLSRoot(), certificate.ID, created.Id)
	if err != nil {
		return cleanup(err)
	}
	if err := checkPinningCandidate(created); err != nil {
		return cleanup(err)
	}
	ReportDeploymentPhase(ctx, "prepared")
	if !wantedEnable {
		return localTLSFingerprintState(created)
	}
	deploymentLock.Lock()
	defer deploymentLock.Unlock()
	var nginxAfter map[string][]byte
	nginxBefore, nginxAfter, err = preparePinningNginx(ctx, created, request)
	if err != nil {
		return cleanup(err)
	}
	if _, err := s.SetInboundEnable(created.Id, true); err != nil {
		return cleanup(err)
	}
	if err := (&XrayService{}).RestartXray(false); err != nil {
		return cleanup(err)
	}
	created.Enable = true
	if len(nginxAfter) > 0 {
		if err := checkPinningNginxUnchanged(nginxBefore); err != nil {
			return cleanup(err)
		}
		nginxChanged = true
		if err := applyNginxFiles(ctx, nginxAfter); err != nil {
			return cleanup(err)
		}
	}
	if err := verifyPinnedLeaf(ctx, created, request, certificate.PublicCertificate); err != nil {
		return cleanup(err)
	}
	active, err := pinningInbound(created, request, certificate.PublicCertificate, "applied_on_node")
	if err != nil {
		return cleanup(err)
	}
	if err := database.GetDB().Model(&model.Inbound{}).Where("id = ?", created.Id).Update("stream_settings", active.StreamSettings).Error; err != nil {
		return cleanup(err)
	}
	ReportDeploymentPhase(ctx, "applied_on_node")
	InvalidateSubData()
	return localTLSFingerprintState(active)
}
