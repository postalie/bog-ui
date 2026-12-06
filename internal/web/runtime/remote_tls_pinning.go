package runtime

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/mhsanaei/3x-ui/v3/internal/tlspin"
	"github.com/mhsanaei/3x-ui/v3/internal/web/entity"
)

func (r *Remote) tlsFingerprintPath(ctx context.Context, tag string) (string, error) {
	id, err := r.resolveRemoteID(ctx, tag)
	if err != nil {
		return "", err
	}
	return "panel/api/inbounds/" + strconv.Itoa(id) + "/tls-pinning", nil
}

func (r *Remote) CreateTLSFingerprint(ctx context.Context, request entity.PinningDraftRequest, onPhase func(string)) (tlspin.PinningState, error) {
	request.Inbound.NodeID = nil
	request.Inbound.Tag = stripNodeInboundTagPrefix(r.node.Id, request.Inbound.Tag)
	env, err := r.do(ctx, http.MethodPost, "panel/api/inbounds/tls-pinning", request)
	if err != nil {
		return tlspin.PinningState{}, err
	}
	var job struct {
		nodeCertificateJob
		Pinning *tlspin.PinningState `json:"tlsPinning"`
	}
	if err := json.Unmarshal(env.Obj, &job); err != nil || job.ID == "" {
		return tlspin.PinningState{}, errors.New("node did not start inbound TLS preparation")
	}
	for job.Status == "running" {
		select {
		case <-ctx.Done():
			return tlspin.PinningState{}, fmt.Errorf("node creation job %s may still be running: %w", job.ID, ctx.Err())
		case <-time.After(1500 * time.Millisecond):
		}
		env, err := r.do(ctx, http.MethodGet, "panel/api/server/deployment/jobs/"+url.PathEscape(job.ID), nil)
		if err != nil {
			return tlspin.PinningState{}, fmt.Errorf("cannot confirm node creation job %s; intervention required: %w", job.ID, err)
		}
		if err := json.Unmarshal(env.Obj, &job); err != nil {
			return tlspin.PinningState{}, err
		}
		if onPhase != nil && job.Phase != "" {
			onPhase(job.Phase)
		}
	}
	if job.Status != "done" {
		return tlspin.PinningState{}, &tlspin.ApplyError{Phase: job.Phase, Err: errors.New(job.Error)}
	}
	if job.Pinning == nil || job.Pinning.Certificate == nil || job.Pinning.InboundID <= 0 {
		return tlspin.PinningState{}, errors.New("node did not return the prepared inbound; intervention required")
	}
	return *job.Pinning, nil
}

func (r *Remote) TLSFingerprintState(ctx context.Context, tag string) (tlspin.PinningState, error) {
	path, err := r.tlsFingerprintPath(ctx, tag)
	if err != nil {
		return tlspin.PinningState{}, err
	}
	env, err := r.do(ctx, http.MethodGet, path, nil)
	if err != nil {
		return tlspin.PinningState{}, fmt.Errorf("cannot inspect TLS pinning on node %s (verify connectivity and update its panel): %w", r.node.Name, err)
	}
	var state tlspin.PinningState
	if err := json.Unmarshal(env.Obj, &state); err != nil {
		return state, fmt.Errorf("decode node TLS pinning state: %w", err)
	}
	return state, nil
}

func (r *Remote) ApplyTLSFingerprint(ctx context.Context, tag string, request tlspin.PinningRequest, onPhase func(string)) (tlspin.PinningState, error) {
	path, err := r.tlsFingerprintPath(ctx, tag)
	if err != nil {
		return tlspin.PinningState{}, err
	}
	env, err := r.do(ctx, http.MethodPost, path, request)
	if err != nil {
		return tlspin.PinningState{}, err
	}
	var job nodeCertificateJob
	if err := json.Unmarshal(env.Obj, &job); err != nil || job.ID == "" {
		return tlspin.PinningState{}, fmt.Errorf("node %s did not start a TLS pinning operation", r.node.Name)
	}
	for job.Status == "running" {
		select {
		case <-ctx.Done():
			return tlspin.PinningState{}, fmt.Errorf("node operation %s may still be running; inspect it before retrying: %w", job.ID, ctx.Err())
		case <-time.After(1500 * time.Millisecond):
		}
		env, err = r.do(ctx, http.MethodGet, "panel/api/server/deployment/jobs/"+url.PathEscape(job.ID), nil)
		if err != nil {
			return tlspin.PinningState{}, fmt.Errorf("cannot confirm node operation %s; intervention required: %w", job.ID, err)
		}
		if err := json.Unmarshal(env.Obj, &job); err != nil {
			return tlspin.PinningState{}, err
		}
		if onPhase != nil && job.Phase != "" {
			onPhase(job.Phase)
		}
	}
	if job.Status != "done" {
		return tlspin.PinningState{}, &tlspin.ApplyError{Phase: job.Phase, Err: errors.New("node TLS pinning failed: " + job.Error)}
	}
	return r.TLSFingerprintState(ctx, tag)
}
