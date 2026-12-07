package service

import (
	"context"
	"crypto/subtle"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/mhsanaei/3x-ui/v3/internal/config"
	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/tlspin"
	"github.com/mhsanaei/3x-ui/v3/internal/util/json_util"
	"github.com/mhsanaei/3x-ui/v3/internal/xray"
)

func pinningTransportAvailable(ib *model.Inbound) error {
	if !slices.Contains([]model.Protocol{model.VLESS, model.VMESS, model.Trojan, model.Shadowsocks}, ib.Protocol) {
		return errors.New("this protocol has no authenticated TLS pinning verifier")
	}
	var stream map[string]any
	if err := json.Unmarshal([]byte(ib.StreamSettings), &stream); err != nil {
		return err
	}
	if !slices.Contains([]string{"tcp", "raw", "ws", "xhttp", "grpc", "httpupgrade"}, stringOf(stream["network"])) {
		return errors.New("this transport has no managed TLS pinning verifier")
	}
	if _, err := exec.LookPath(xray.GetBinaryPath()); err != nil {
		return errors.New("Xray binary is required to validate and verify TLS pinning")
	}
	if process := currentXrayProcess(); process == nil || !process.IsRunning() {
		return errors.New("start Xray before applying and verifying TLS pinning")
	}
	return nil
}

func checkPinningCandidate(ib *model.Inbound) error {
	binary, err := exec.LookPath(xray.GetBinaryPath())
	if err != nil {
		return err
	}
	candidate, err := (&XrayService{}).GetXrayConfig()
	if err != nil {
		return err
	}
	built, err := (&InboundService{}).buildInboundForLocalRuntime(database.GetDB(), ib)
	if err != nil {
		return err
	}
	candidate.InboundConfigs = slices.DeleteFunc(candidate.InboundConfigs, func(item xray.InboundConfig) bool { return item.Tag == ib.Tag })
	candidate.InboundConfigs = append(candidate.InboundConfigs, *built.GenXrayInboundConfig())
	if err := xray.CheckConfig(binary, candidate); err != nil {
		return fmt.Errorf("installed Xray rejected the staged TLS configuration: %s", coreTestFailure(err))
	}
	return nil
}

func verifyPinnedLeaf(ctx context.Context, ib *model.Inbound, request tlspin.PinningRequest, certificate tlspin.PublicCertificate) error {
	var stream map[string]any
	if err := json.Unmarshal([]byte(ib.StreamSettings), &stream); err != nil {
		return err
	}
	var alpn []string
	if values, ok := childMap(stream, "tlsSettings")["alpn"].([]any); ok {
		for _, value := range values {
			if text, ok := value.(string); ok {
				alpn = append(alpn, text)
			}
		}
	}
	if len(alpn) == 0 && (stream["network"] == "grpc" || stream["network"] == "xhttp") {
		alpn = []string{"h2"}
	}
	dial := func(pin string) (string, error) {
		// CA trust is replaced by an exact leaf pin; this callback is mandatory.
		settings := &tls.Config{
			ServerName: request.SNI, NextProtos: alpn, MinVersion: tls.VersionTLS12,
			InsecureSkipVerify: true, VerifyConnection: func(state tls.ConnectionState) error {
				if len(state.PeerCertificates) == 0 {
					return errors.New("server did not present a leaf certificate")
				}
				leaf := state.PeerCertificates[0]
				if leaf.IsCA || time.Now().Before(leaf.NotBefore) || !time.Now().Before(leaf.NotAfter) {
					return errors.New("server presented an invalid leaf certificate")
				}
				if subtle.ConstantTimeCompare([]byte(tlspin.LeafHash(leaf)), []byte(pin)) != 1 {
					return errors.New("the external endpoint presents a different TLS certificate")
				}
				return nil
			},
		}
		probe, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		connection, err := (&tls.Dialer{NetDialer: &net.Dialer{Timeout: 8 * time.Second}, Config: settings}).DialContext(probe, "tcp", net.JoinHostPort(request.Address, strconv.Itoa(request.Port)))
		if err != nil {
			return "", err
		}
		defer connection.Close()
		return connection.(*tls.Conn).ConnectionState().NegotiatedProtocol, nil
	}
	var negotiated string
	deadline := time.Now().Add(8 * time.Second)
	for {
		var err error
		negotiated, err = dial(certificate.SHA256)
		if err == nil {
			break
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("external TLS handshake failed: %w", err)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(150 * time.Millisecond):
		}
	}
	if network := stringOf(stream["network"]); (network == "grpc" || network == "xhttp" && slices.Contains(alpn, "h2")) && negotiated != "h2" {
		return errors.New("the external endpoint did not negotiate the required h2 ALPN")
	}
	if _, err := dial(strings.Repeat("0", 64)); err == nil {
		return errors.New("negative TLS pin verification unexpectedly succeeded")
	}
	return nil
}

func verifyPinnedInbound(ctx context.Context, ib *model.Inbound, request tlspin.PinningRequest, certificate tlspin.PublicCertificate) error {
	if err := verifyPinnedLeaf(ctx, ib, request, certificate); err != nil {
		return err
	}
	client, err := pinnedClientOutbound(ib, request, certificate.SHA256)
	if err != nil {
		return err
	}
	var trafficErr error
	for attempt := 0; attempt < 3; attempt++ {
		trafficErr = runPinnedClient(ctx, client)
		if trafficErr == nil {
			break
		}
		if err := ctx.Err(); err != nil {
			return err
		}
	}
	if trafficErr != nil {
		return fmt.Errorf("authenticated Xray transport verification failed: %w", trafficErr)
	}
	childMap(childMap(client, "streamSettings"), "tlsSettings")["pinnedPeerCertSha256"] = strings.Repeat("0", 64)
	if err := runPinnedClient(ctx, client); err == nil {
		return errors.New("Xray accepted an incorrect certificate pin")
	}
	return nil
}

func pinnedClientOutbound(ib *model.Inbound, request tlspin.PinningRequest, pin string) (map[string]any, error) {
	built, err := (&InboundService{}).buildInboundForLocalRuntime(database.GetDB(), ib)
	if err != nil {
		return nil, err
	}
	var settings, stream map[string]any
	if err := json.Unmarshal([]byte(built.Settings), &settings); err != nil {
		return nil, err
	}
	if err := json.Unmarshal([]byte(built.StreamSettings), &stream); err != nil {
		return nil, err
	}
	clients, _ := settings["clients"].([]any)
	if len(clients) == 0 {
		return nil, errors.New("an existing enabled client is required for transport verification; no clients were created")
	}
	credential, _ := clients[0].(map[string]any)
	if credential == nil {
		return nil, errors.New("invalid client credentials")
	}
	outSettings := map[string]any{"address": request.Address, "port": request.Port}
	switch ib.Protocol {
	case model.VLESS:
		outSettings["id"], outSettings["flow"] = credential["id"], credential["flow"]
		outSettings["encryption"] = firstNonEmptyString(stringOf(settings["encryption"]), "none")
	case model.VMESS:
		outSettings["id"], outSettings["security"] = credential["id"], "auto"
	case model.Trojan:
		outSettings["password"] = credential["password"]
	case model.Shadowsocks:
		method := stringOf(settings["method"])
		password := stringOf(credential["password"])
		if strings.HasPrefix(method, "2022-") {
			password = stringOf(settings["password"]) + ":" + password
		}
		outSettings["method"], outSettings["password"] = method, password
	}
	clientStream, err := probeClientStream(stream, stream, credential)
	if err != nil {
		return nil, err
	}
	delete(clientStream, "externalProxy")
	tlsSettings := childMap(clientStream, "tlsSettings")
	tlsSettings["serverName"], tlsSettings["pinnedPeerCertSha256"] = request.SNI, pin
	result := map[string]any{"tag": "probe-client", "protocol": string(ib.Protocol), "settings": outSettings, "streamSettings": clientStream}
	for name, raw := range map[string]string{"sockopt": ib.SubSockopt, "finalmask": ib.SubFinalMask, "mux": ib.SubMux} {
		if raw == "" {
			continue
		}
		var value map[string]any
		if err := json.Unmarshal([]byte(raw), &value); err != nil {
			return nil, err
		}
		if name == "mux" {
			result[name] = value
		} else {
			clientStream[name] = value
		}
	}
	return result, nil
}

func runPinnedClient(ctx context.Context, outbound map[string]any) error {
	ports, release, err := reserveProbePorts(1)
	if err != nil {
		return err
	}
	defer release()
	outbounds, err := json.Marshal([]any{outbound})
	if err != nil {
		return err
	}
	cfg := &xray.Config{
		LogConfig: json_util.RawMessage(`{"loglevel":"none"}`),
		InboundConfigs: []xray.InboundConfig{{
			Listen: json_util.RawMessage(`"127.0.0.1"`), Port: ports[0], Protocol: "socks",
			Settings: json_util.RawMessage(`{"auth":"noauth","udp":false}`), Tag: "pin-probe",
		}}, OutboundConfigs: outbounds,
	}
	file, err := os.CreateTemp(config.GetBinFolderPath(), "xray_pin_probe_*.json")
	if err != nil {
		return err
	}
	path := file.Name()
	if err := file.Chmod(0o600); err != nil {
		file.Close()
		os.Remove(path)
		return err
	}
	file.Close()
	defer os.Remove(path)
	proc := xray.NewTestProcess(cfg, path)
	release()
	if err := proc.Start(); err != nil {
		return errors.New("TLS verification core could not start")
	}
	defer func() { _ = proc.Stop() }()
	if !waitProbePort(proc, ports[0]) {
		return errors.New("TLS verification core did not become ready")
	}
	proxy, _ := url.Parse(fmt.Sprintf("socks5://127.0.0.1:%d", ports[0]))
	transport := &http.Transport{Proxy: http.ProxyURL(proxy)}
	defer transport.CloseIdleConnections()
	client := &http.Client{Timeout: probeHTTPTimeout, Transport: transport}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, probeURL, nil)
	if err != nil {
		return err
	}
	response, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("test request did not pass through the pinned transport: %w", err)
	}
	defer response.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 4096))
	if response.StatusCode != http.StatusNoContent {
		return fmt.Errorf("transport test returned HTTP %d", response.StatusCode)
	}
	return nil
}
