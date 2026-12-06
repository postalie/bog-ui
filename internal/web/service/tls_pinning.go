package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/mhsanaei/3x-ui/v3/internal/config"
	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/tlspin"
	"github.com/mhsanaei/3x-ui/v3/internal/web/runtime"
)

var tlsPinningLock sync.Mutex

var nodeInboundMutationLocks sync.Map

func nodeInboundMutationLock(id int) *sync.Mutex {
	value, _ := nodeInboundMutationLocks.LoadOrStore(id, &sync.Mutex{})
	return value.(*sync.Mutex)
}

func managedTLSRoot() string {
	return filepath.Join(config.GetDBFolderPath(), "managed-tls")
}

func pinningBinding(stream map[string]any) *tlspin.Binding {
	value := childMap(childMap(stream, "tlsSettings"), "settings")["managedTlsPinning"]
	raw, err := json.Marshal(value)
	if err != nil || value == nil {
		return nil
	}
	var binding tlspin.Binding
	if json.Unmarshal(raw, &binding) != nil || binding.Certificate.Type != tlspin.CertificateType {
		return nil
	}
	return &binding
}

func validatePinningTLSHints(stream map[string]any) error {
	tls := childMap(stream, "tlsSettings")
	client := childMap(tls, "settings")
	if client["allowInsecure"] == true || tls["allowInsecure"] == true {
		return errors.New("explicitly disable insecure certificate verification before enabling managed pinning")
	}
	if stringOf(client["verifyPeerCertByName"]) != "" || stringOf(client["echConfigList"]) != "" || stringOf(tls["echServerKeys"]) != "" {
		return errors.New("explicitly resolve certificate-name verification and ECH settings before enabling managed pinning")
	}
	return nil
}

func (s *InboundService) TLSFingerprintState(ctx context.Context, id int) (tlspin.PinningState, error) {
	ib, err := s.GetInbound(id)
	if err != nil {
		return tlspin.PinningState{}, err
	}
	if ib.NodeID != nil {
		rt, err := s.runtimeFor(ib)
		if err != nil {
			return tlspin.PinningState{}, err
		}
		remote, ok := rt.(*runtime.Remote)
		if !ok {
			return tlspin.PinningState{}, errors.New("cannot access the selected node")
		}
		state, err := remote.TLSFingerprintState(ctx, ib.Tag)
		if err != nil {
			return state, err
		}
		state.InboundID, state.NodeID, state.Tag = ib.Id, *ib.NodeID, ib.Tag
		state.Revision = pinningRevision(ib, state.Revision)
		return state, nil
	}
	return localTLSFingerprintState(ib)
}

func pinningRevision(ib *model.Inbound, physical string) string {
	copy := *ib
	copy.Up, copy.Down, copy.LastTrafficResetTime = 0, 0, 0
	copy.ClientStats, copy.FallbackParent = nil, nil
	raw, _ := json.Marshal(struct {
		Inbound  model.Inbound
		Physical string
	}{copy, physical})
	var canonical any
	if json.Unmarshal(raw, &canonical) == nil {
		raw, _ = json.Marshal(canonical)
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func equivalentAppliedPinning(left, right *model.Inbound) bool {
	canonical := func(inbound *model.Inbound) string {
		copy := *inbound
		var stream map[string]any
		if json.Unmarshal([]byte(copy.StreamSettings), &stream) != nil {
			return ""
		}
		binding := childMap(childMap(childMap(stream, "tlsSettings"), "settings"), "managedTlsPinning")
		delete(binding, "appliedAt")
		delete(binding, "status")
		raw, _ := json.Marshal(stream)
		copy.StreamSettings = string(raw)
		return pinningRevision(&copy, "")
	}
	l, r := canonical(left), canonical(right)
	return l != "" && l == r
}

func localTLSFingerprintState(ib *model.Inbound) (tlspin.PinningState, error) {
	var stream map[string]any
	if err := json.Unmarshal([]byte(ib.StreamSettings), &stream); err != nil {
		return tlspin.PinningState{}, err
	}
	if stream["security"] != "tls" {
		return tlspin.PinningState{}, errors.New("TLS fingerprint setup requires TLS security")
	}
	tls := childMap(stream, "tlsSettings")
	state := tlspin.PinningState{
		InboundID: ib.Id, Tag: ib.Tag, Revision: pinningRevision(ib, ""),
		Mode: "direct", Port: ib.Port, SNI: stringOf(tls["serverName"]), Name: "vpn.internal", Days: 365,
		Conflicts: []string{}, Status: "unconfigured",
	}
	if ib.ShareAddrStrategy == "custom" {
		state.Address = ib.ShareAddr
	}
	if proxies, ok := stream["externalProxy"].([]any); ok && len(proxies) > 0 {
		proxy, _ := proxies[0].(map[string]any)
		state.Address = stringOf(proxy["dest"])
		if port, ok := proxy["port"].(float64); ok {
			state.Port = int(port)
		}
		if ib.Listen == "127.0.0.1" && childMap(stream, "sockopt")["acceptProxyProtocol"] == true && state.Port == 443 {
			state.Mode = "nginx"
		}
	}
	if state.Address == "" {
		if ip := net.ParseIP(ib.Listen); ip != nil && !ip.IsUnspecified() && !ip.IsLoopback() {
			state.Address = ib.Listen
		}
	}
	state.Address = strings.TrimSuffix(strings.TrimPrefix(state.Address, "["), "]")
	if binding := pinningBinding(stream); binding != nil {
		state.Certificate = &binding.Certificate
		state.Name, state.Status = binding.Certificate.Name, binding.Status
		state.Days = int(time.Duration(binding.Certificate.NotAfter-binding.Certificate.NotBefore) * time.Millisecond / (24 * time.Hour))
		if stored, err := tlspin.Read(managedTLSRoot(), binding.Certificate.ID, ib.Id); err != nil {
			state.Conflicts = append(state.Conflicts, err.Error())
			state.Status = "intervention_required"
		} else {
			serving := false
			if certificates, ok := tls["certificates"].([]any); ok {
				for _, raw := range certificates {
					entry, _ := raw.(map[string]any)
					serving = serving || entry["certificateFile"] == binding.Certificate.CertFile && entry["keyFile"] == binding.Certificate.KeyFile
				}
			}
			pins, _ := childMap(tls, "settings")["pinnedPeerCertSha256"].([]any)
			if !serving || len(pins) != 1 || !slices.Contains(pins, any(binding.Certificate.SHA256)) || state.SNI != binding.SNI || state.Address != binding.Address || state.Port != binding.Port || state.Mode != binding.Mode || stored.PublicCertificate != binding.Certificate {
				state.Status = "out_of_sync"
				state.Conflicts = append(state.Conflicts, "stored inbound no longer matches its managed certificate binding")
			}
		}
	}
	return state, nil
}

func normalizePinningAddress(request *tlspin.PinningRequest) error {
	address, err := normalizeInboundShareHost(request.Address)
	if err != nil {
		return err
	}
	request.Address = strings.TrimSuffix(strings.TrimPrefix(address, "["), "]")
	return nil
}

func pinningHostConflicts(id int, request tlspin.PinningRequest, pin string) ([]string, error) {
	var hosts []model.Host
	if err := database.GetDB().Where("inbound_id = ? AND is_disabled = ?", id, false).Find(&hosts).Error; err != nil {
		return nil, err
	}
	var conflicts []string
	for _, host := range hosts {
		var fields []string
		if host.Security != "" && host.Security != "same" && host.Security != "tls" {
			fields = append(fields, "security")
		}
		if host.Sni != "" && host.Sni != request.SNI || len(host.Snis) > 0 {
			fields = append(fields, "SNI")
		}
		if host.OverrideSniFromAddress || host.KeepSniBlank {
			fields = append(fields, "SNI override")
		}
		if len(host.PinnedPeerCertSha256) > 0 && (request.Renew || pin == "" || !slices.Contains(host.PinnedPeerCertSha256, pin)) {
			fields = append(fields, "manual certificate pin")
		}
		if host.VerifyPeerCertByName != "" || host.AllowInsecure || host.EchConfigList != "" {
			fields = append(fields, "certificate verification / ECH")
		}
		if host.Address != "" && host.Address != request.Address || host.Port != 0 && host.Port != request.Port {
			fields = append(fields, "client endpoint")
		}
		if len(fields) > 0 {
			conflicts = append(conflicts, fmt.Sprintf("Host #%d (%s): %s; explicitly edit this Host before applying", host.Id, host.Remark, strings.Join(fields, ", ")))
		}
	}
	return conflicts, nil
}

func validatePinningRequest(ib *model.Inbound, request tlspin.PinningRequest) error {
	if request.Mode == "external" {
		return errors.New("an external TLS terminator presents its own certificate; use direct TLS or nginx TLS passthrough")
	}
	if request.Mode != "direct" && request.Mode != "nginx" {
		return errors.New("invalid TLS connection mode")
	}
	if request.Mode == "nginx" && (!ValidDeploymentDomain(strings.ToLower(request.SNI)) || net.ParseIP(request.SNI) != nil) {
		return errors.New("nginx SNI routing requires a DNS hostname")
	}
	if request.Port < 1 || request.Port > 65535 {
		return errors.New("invalid client port")
	}
	if request.Address == "" {
		return errors.New("client connection address is required")
	}
	if _, err := normalizeInboundShareHost(request.Address); err != nil {
		return err
	}
	if err := tlspin.ValidateName(request.SNI); err != nil {
		return fmt.Errorf("client SNI: %w", err)
	}
	if err := tlspin.ValidateName(request.Name); err != nil {
		return err
	}
	if request.Days < 1 || request.Days > 3650 {
		return errors.New("certificate validity must be between 1 and 3650 days")
	}
	if !ib.Enable || ib.ExpiryTime > 0 && ib.ExpiryTime < time.Now().UnixMilli() {
		return errors.New("enable this inbound before applying and verifying TLS")
	}
	return nil
}

func pinningInbound(ib *model.Inbound, request tlspin.PinningRequest, certificate tlspin.PublicCertificate, status string) (*model.Inbound, error) {
	var stream map[string]any
	if err := json.Unmarshal([]byte(ib.StreamSettings), &stream); err != nil {
		return nil, err
	}
	tls := childMap(stream, "tlsSettings")
	certificates, _ := tls["certificates"].([]any)
	selected := -1
	for i, raw := range certificates {
		entry, _ := raw.(map[string]any)
		if usage := stringOf(entry["usage"]); usage != "verify" && usage != "issue" {
			if selected >= 0 {
				return nil, errors.New("multiple TLS leaf certificates: select a single serving certificate before using the wizard")
			}
			selected = i
		}
	}
	entry := map[string]any{}
	if selected >= 0 {
		entry, _ = certificates[selected].(map[string]any)
	} else {
		certificates = append(certificates, entry)
		selected = len(certificates) - 1
	}
	if entry == nil {
		return nil, errors.New("invalid TLS certificate entry")
	}
	delete(entry, "certificate")
	delete(entry, "key")
	delete(entry, "useFile")
	entry["certificateFile"], entry["keyFile"], entry["usage"] = certificate.CertFile, certificate.KeyFile, "encipherment"
	certificates[selected] = entry
	tls["certificates"], tls["serverName"] = certificates, request.SNI
	if request.SNI != certificate.Name {
		tls["rejectUnknownSni"] = false
	}
	settings := childMap(tls, "settings")
	settings["pinnedPeerCertSha256"] = []string{certificate.SHA256}
	settings["managedTlsPinning"] = tlspin.Binding{
		Certificate: certificate, Mode: request.Mode,
		Address: request.Address, Port: request.Port, SNI: request.SNI, AppliedAt: time.Now().UnixMilli(), Status: status,
	}
	tls["settings"] = settings
	stream["tlsSettings"] = tls
	proxies, _ := stream["externalProxy"].([]any)
	if len(proxies) > 1 {
		return nil, errors.New("multiple external endpoints: configure the selected endpoint in Basics or Hosts first")
	}
	if len(proxies) == 1 {
		proxy, _ := proxies[0].(map[string]any)
		proxy["dest"], proxy["port"] = request.Address, request.Port
	}
	raw, err := json.Marshal(stream)
	if err != nil {
		return nil, err
	}
	result := *ib
	result.StreamSettings, result.ShareAddrStrategy, result.ShareAddr = string(raw), "custom", request.Address
	return &result, nil
}

func (s *InboundService) ApplyTLSFingerprint(ctx context.Context, id int, request tlspin.PinningRequest) (tlspin.PinningState, error) {
	ReportDeploymentPhase(ctx, "validating")
	if err := normalizePinningAddress(&request); err != nil {
		return tlspin.PinningState{}, err
	}
	tlsPinningLock.Lock()
	defer tlsPinningLock.Unlock()
	ib, err := s.GetInbound(id)
	if err != nil {
		return tlspin.PinningState{}, err
	}
	if err := validatePinningRequest(ib, request); err != nil {
		return tlspin.PinningState{}, err
	}
	state, err := s.TLSFingerprintState(ctx, id)
	if err != nil {
		return state, err
	}
	if request.Revision == "" || request.Revision != state.Revision {
		return state, errors.New("inbound changed since the wizard opened; reload it before applying")
	}
	pin := ""
	if state.Certificate != nil {
		pin = state.Certificate.SHA256
	}
	conflicts, err := pinningHostConflicts(id, request, pin)
	if err != nil {
		return state, err
	}
	if len(conflicts) > 0 {
		return state, errors.New(strings.Join(conflicts, "; "))
	}
	if ib.NodeID != nil {
		return s.applyRemoteTLSFingerprint(ctx, ib, request)
	}
	if request.Mode != state.Mode {
		return state, errors.New("change the nginx/listener mode in Basics and save it before opening the TLS wizard")
	}
	var stream map[string]any
	_ = json.Unmarshal([]byte(ib.StreamSettings), &stream)
	if err := validatePinningTLSHints(stream); err != nil {
		return state, err
	}
	if request.Mode == "direct" && (ib.Listen == "127.0.0.1" || childMap(stream, "sockopt")["acceptProxyProtocol"] == true) {
		return state, errors.New("this listener requires a proxy; configure a public direct listener or nginx passthrough first")
	}
	if err := pinningTransportAvailable(ib); err != nil {
		return state, err
	}
	deploymentLock.Lock()
	defer deploymentLock.Unlock()
	nginxBefore, nginxAfter, err := preparePinningNginx(ctx, ib, request)
	if err != nil {
		return state, err
	}
	var certificate tlspin.StoredCertificate
	version := 1
	if state.Certificate != nil {
		stored, readErr := tlspin.ReadForRenewal(managedTLSRoot(), state.Certificate.ID, id)
		if readErr != nil {
			return state, fmt.Errorf("managed certificate ownership or stored pair is invalid: %w", readErr)
		}
		version = stored.Version + 1
		if !request.Renew {
			certificate, err = tlspin.Read(managedTLSRoot(), state.Certificate.ID, id)
			if err != nil {
				return state, fmt.Errorf("stored certificate cannot be reused; explicitly renew it: %w", err)
			}
			days := int(time.Duration(certificate.NotAfter-certificate.NotBefore) * time.Millisecond / (24 * time.Hour))
			if certificate.Name != request.Name || days != request.Days {
				return state, errors.New("changing the certificate name or validity requires explicit renewal")
			}
		}
	}
	if certificate.ID == "" {
		certificate, err = tlspin.Stage(managedTLSRoot(), id, version, request.Name, request.Days)
		if err != nil {
			return state, err
		}
	}
	ReportDeploymentPhase(ctx, "prepared")
	prepared, err := pinningInbound(ib, request, certificate.PublicCertificate, "applied_on_node")
	if err != nil {
		return state, err
	}
	if _, err := pinnedClientOutbound(prepared, request, certificate.SHA256); err != nil {
		return state, err
	}
	if err := checkPinningCandidate(prepared); err != nil {
		return state, err
	}
	operation := *s
	operation.HoldSubInvalidation = true
	operation.ExpectedPinningRevision = pinningRevision(ib, "")
	if _, _, err := operation.UpdateInbound(prepared); err != nil {
		return state, err
	}
	nginxChanged := false
	rollback := func(cause error) (tlspin.PinningState, error) {
		current, readErr := s.GetInbound(id)
		if readErr != nil || pinningRevision(current, "") != pinningRevision(prepared, "") {
			ReportDeploymentPhase(ctx, "intervention_required")
			return state, fmt.Errorf("TLS apply failed (%w); concurrent change prevents automatic rollback, intervention required", cause)
		}
		recovery, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		recoveryService := operation
		recoveryService.ExpectedPinningRevision = pinningRevision(current, "")
		_, _, dbErr := recoveryService.UpdateInbound(ib)
		coreErr := (&XrayService{}).RestartXray(false)
		var nginxErr error
		if nginxChanged {
			nginxErr = applyNginxFiles(recovery, nginxBefore)
		}
		if failure := errors.Join(dbErr, coreErr, nginxErr); failure != nil {
			ReportDeploymentPhase(ctx, "intervention_required")
			return state, fmt.Errorf("TLS apply failed (%w); rollback incomplete, intervention required: %w", cause, failure)
		}
		ReportDeploymentPhase(ctx, "rolled_back")
		return state, fmt.Errorf("TLS apply failed; previous configuration restored: %w", cause)
	}
	if err := (&XrayService{}).RestartXray(false); err != nil {
		return rollback(err)
	}
	if len(nginxAfter) > 0 {
		if err := checkPinningNginxUnchanged(nginxBefore); err != nil {
			return rollback(err)
		}
		nginxChanged = true
		if err := applyNginxFiles(ctx, nginxAfter); err != nil {
			return rollback(err)
		}
	}
	ReportDeploymentPhase(ctx, "applied_on_node")
	if err := verifyPinnedInbound(ctx, prepared, request, certificate.PublicCertificate); err != nil {
		return rollback(err)
	}
	verified, err := pinningInbound(prepared, request, certificate.PublicCertificate, "verified")
	if err != nil {
		return rollback(err)
	}
	commit := database.GetDB().Model(&model.Inbound{}).Where("id = ? AND stream_settings = ? AND share_addr = ? AND port = ?", id, prepared.StreamSettings, prepared.ShareAddr, prepared.Port).
		Update("stream_settings", verified.StreamSettings)
	if commit.Error != nil {
		return rollback(commit.Error)
	}
	if commit.RowsAffected != 1 {
		ReportDeploymentPhase(ctx, "intervention_required")
		return state, errors.New("concurrent change prevented verification commit; intervention required")
	}
	InvalidateSubData()
	ReportDeploymentPhase(ctx, "verified")
	return localTLSFingerprintState(verified)
}

func (s *InboundService) applyRemoteTLSFingerprint(ctx context.Context, ib *model.Inbound, request tlspin.PinningRequest) (tlspin.PinningState, error) {
	mutation := nodeInboundMutationLock(*ib.NodeID)
	mutation.Lock()
	defer mutation.Unlock()
	rt, err := s.runtimeFor(ib)
	if err != nil {
		return tlspin.PinningState{}, err
	}
	remote, ok := rt.(*runtime.Remote)
	if !ok {
		return tlspin.PinningState{}, errors.New("selected node is unavailable")
	}
	physical, err := remote.TLSFingerprintState(ctx, ib.Tag)
	if err != nil {
		return physical, err
	}
	request.Revision = physical.Revision
	physical, err = remote.ApplyTLSFingerprint(ctx, ib.Tag, request, func(phase string) { ReportDeploymentPhase(ctx, phase) })
	if err != nil {
		var applyError *tlspin.ApplyError
		if errors.As(err, &applyError) && applyError.Phase != "" {
			ReportDeploymentPhase(ctx, applyError.Phase)
		} else {
			ReportDeploymentPhase(ctx, "intervention_required")
		}
		return physical, err
	}
	if physical.Status != "verified" || physical.Certificate == nil {
		ReportDeploymentPhase(ctx, "intervention_required")
		return physical, errors.New("node did not confirm the applied certificate and transport")
	}
	updated, err := pinningInbound(ib, request, *physical.Certificate, "verified")
	if err != nil {
		ReportDeploymentPhase(ctx, "intervention_required")
		return physical, fmt.Errorf("node changed but master could not store its certificate; intervention required: %w", err)
	}
	operation := *s
	operation.ExpectedPinningRevision = pinningRevision(ib, "")
	if _, _, err := operation.UpdateInbound(updated); err != nil {
		current, readErr := s.GetInbound(ib.Id)
		if readErr == nil {
			synced := *ib
			synced.StreamSettings = updated.StreamSettings
			if current.ShareAddrStrategy == updated.ShareAddrStrategy && current.ShareAddr == updated.ShareAddr {
				synced.ShareAddrStrategy, synced.ShareAddr = updated.ShareAddrStrategy, updated.ShareAddr
			}
			if equivalentAppliedPinning(current, &synced) {
				operation.ExpectedPinningRevision = pinningRevision(current, "")
				if _, _, retryErr := operation.UpdateInbound(updated); retryErr == nil {
					ReportDeploymentPhase(ctx, "verified")
					return s.TLSFingerprintState(ctx, ib.Id)
				}
			}
		}
		ReportDeploymentPhase(ctx, "intervention_required")
		return physical, fmt.Errorf("node changed but master could not store its certificate; intervention required: %w", err)
	}
	ReportDeploymentPhase(ctx, "verified")
	return s.TLSFingerprintState(ctx, ib.Id)
}
