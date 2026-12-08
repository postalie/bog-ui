package service

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/google/uuid"
	"golang.org/x/crypto/curve25519"

	"github.com/mhsanaei/3x-ui/v3/internal/config"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/util/json_util"
	"github.com/mhsanaei/3x-ui/v3/internal/util/random"
	"github.com/mhsanaei/3x-ui/v3/internal/xray"
)

const (
	probeURL          = "http://www.gstatic.com/generate_204"
	probeEmail        = "bog-probe"
	probeStartTimeout = 5 * time.Second
	probeHTTPTimeout  = 10 * time.Second
)

// probeProtocols are the inbounds a probe can dial: their client side is a plain Xray outbound.
var probeProtocols = map[model.Protocol]bool{
	model.VLESS: true, model.VMESS: true, model.Trojan: true, model.Shadowsocks: true, model.Hysteria: true,
}

// probeInbound proves an inbound carries traffic before it is applied: a throwaway core runs a
// loopback copy of it with a test client, a client outbound built from the same inbound dials
// it, and generate_204 must come back through the pair.
func probeInbound(inbound *model.Inbound, runtime *xray.InboundConfig) (ConfigProblem, bool) {
	if !probeProtocols[inbound.Protocol] {
		return ConfigProblem{}, false
	}
	if _, err := os.Stat(xray.GetBinaryPath()); err != nil {
		return ConfigProblem{}, false
	}
	// Without a direct route to the probe URL a failure would say nothing about the inbound.
	if !directProbeReachable() {
		return ConfigProblem{}, false
	}
	server, client, err := probePair(inbound, runtime)
	if err != nil {
		return ConfigProblem{}, false
	}
	if detail := runProbe(server, client); detail != "" {
		if target, sni, ok := realityTargetOf(server); ok {
			if reason := (&ServerService{}).RealityTargetProblem(target, sni); reason != "" {
				return ConfigProblem{
					Source:  "probe",
					Code:    "reality_target",
					Params:  map[string]string{"tag": runtime.Tag, "target": target},
					Message: fmt.Sprintf("inbound %q: %s", runtime.Tag, reason),
				}, true
			}
		}
		return ConfigProblem{
			Source:  "probe",
			Code:    "probe_failed",
			Params:  map[string]string{"tag": runtime.Tag, "url": probeURL},
			Message: fmt.Sprintf("inbound %q: a test client could not reach %s through it: %s", runtime.Tag, probeURL, detail),
		}, true
	}
	return ConfigProblem{}, false
}

// realityTargetOf reads the REALITY target and first server name of a probe copy's stream.
func realityTargetOf(server xray.InboundConfig) (string, string, bool) {
	var stream struct {
		Security        string `json:"security"`
		RealitySettings struct {
			Target      string   `json:"target"`
			Dest        string   `json:"dest"`
			ServerNames []string `json:"serverNames"`
		} `json:"realitySettings"`
	}
	if json.Unmarshal(server.StreamSettings, &stream) != nil || stream.Security != "reality" {
		return "", "", false
	}
	target := firstNonEmptyString(stream.RealitySettings.Target, stream.RealitySettings.Dest)
	sni := ""
	if len(stream.RealitySettings.ServerNames) > 0 {
		sni = stream.RealitySettings.ServerNames[0]
	}
	return target, sni, target != ""
}

func directProbeReachable() bool {
	resp, err := probeGet(&http.Client{Timeout: 5 * time.Second})
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, resp.Body)
	return resp.StatusCode == http.StatusNoContent
}

// probePair returns the loopback copy of the inbound (with only the test client) and the client
// outbound that dials it. Port 0 in both is filled in by runProbe.
func probePair(inbound *model.Inbound, runtime *xray.InboundConfig) (xray.InboundConfig, map[string]any, error) {
	var settings map[string]any
	if err := json.Unmarshal(runtime.Settings, &settings); err != nil {
		return xray.InboundConfig{}, nil, err
	}
	var serverStream map[string]any
	if len(runtime.StreamSettings) > 0 {
		if err := json.Unmarshal(runtime.StreamSettings, &serverStream); err != nil {
			return xray.InboundConfig{}, nil, err
		}
	}
	// The stored stream keeps the panel-only client hints (fingerprint, publicKey) runtime drops.
	var fullStream map[string]any
	if inbound.StreamSettings != "" {
		_ = json.Unmarshal([]byte(inbound.StreamSettings), &fullStream)
	}
	if serverStream == nil {
		serverStream = map[string]any{}
	}
	disableProxyProtocol(serverStream)
	delete(serverStream, "sockopt")

	// Runtime settings drop the vless client encryption string; the stored ones keep it.
	var fullSettings map[string]any
	_ = json.Unmarshal([]byte(inbound.Settings), &fullSettings)
	testClient, outSettings, err := probeClient(inbound.Protocol, settings, fullSettings)
	if err != nil {
		return xray.InboundConfig{}, nil, err
	}
	settings["clients"] = []any{testClient}
	clientStream, err := probeClientStream(serverStream, fullStream, testClient)
	if err != nil {
		return xray.InboundConfig{}, nil, err
	}
	settingsJSON, _ := json.Marshal(settings)
	streamJSON, _ := json.Marshal(serverStream)
	server := xray.InboundConfig{
		Listen:         json_util.RawMessage(`"127.0.0.1"`),
		Protocol:       runtime.Protocol,
		Settings:       settingsJSON,
		StreamSettings: streamJSON,
		Tag:            "probe-server",
	}
	client := map[string]any{
		"tag":            "probe-client",
		"protocol":       runtime.Protocol,
		"settings":       outSettings,
		"streamSettings": clientStream,
	}
	return server, client, nil
}

// probeClient makes the test client the copy accepts and the outbound settings that log in as it.
func probeClient(protocol model.Protocol, settings, fullSettings map[string]any) (map[string]any, map[string]any, error) {
	address := map[string]any{"address": "127.0.0.1", "port": 0}
	switch protocol {
	case model.VLESS:
		id := uuid.NewString()
		encryption, _ := fullSettings["encryption"].(string)
		if decryption, _ := settings["decryption"].(string); decryption != "" && decryption != "none" && encryption == "" {
			return nil, nil, errors.New("vless encryption key unknown")
		}
		out := map[string]any{"id": id, "encryption": firstNonEmptyString(encryption, "none")}
		maps2(out, address)
		return map[string]any{"id": id, "email": probeEmail}, out, nil
	case model.VMESS:
		id := uuid.NewString()
		out := map[string]any{"id": id, "security": "auto"}
		maps2(out, address)
		return map[string]any{"id": id, "email": probeEmail}, out, nil
	case model.Trojan:
		password := random.Seq(16)
		out := map[string]any{"password": password}
		maps2(out, address)
		return map[string]any{"password": password, "email": probeEmail}, out, nil
	case model.Shadowsocks:
		method, _ := settings["method"].(string)
		if !strings.HasPrefix(method, "2022-") {
			password := random.Seq(16)
			out := map[string]any{"method": method, "password": password}
			maps2(out, address)
			return map[string]any{"password": password, "method": method, "email": probeEmail}, out, nil
		}
		if strings.Contains(method, "chacha20") {
			return nil, nil, errors.New("2022 chacha20 has no multi-user mode")
		}
		// SIP022 user keys are base64 of the cipher's key size; the login is "server:user".
		keyLen := 32
		if strings.Contains(method, "aes-128") {
			keyLen = 16
		}
		key := make([]byte, keyLen)
		if _, err := rand.Read(key); err != nil {
			return nil, nil, err
		}
		password := base64.StdEncoding.EncodeToString(key)
		serverKey, _ := settings["password"].(string)
		out := map[string]any{"method": method, "password": serverKey + ":" + password}
		maps2(out, address)
		return map[string]any{"password": password, "email": probeEmail}, out, nil
	case model.Hysteria:
		auth := random.Seq(16)
		out := map[string]any{"version": 2}
		maps2(out, address)
		return map[string]any{"auth": auth, "email": probeEmail}, out, nil
	}
	return nil, nil, fmt.Errorf("no probe client for %s", protocol)
}

func maps2(dst, src map[string]any) {
	for k, v := range src {
		dst[k] = v
	}
}

func firstNonEmptyString(values ...string) string {
	for _, v := range values {
		if v != "" {
			return v
		}
	}
	return ""
}

// probeClientStream turns the server stream into the client side: same transport and masks,
// TLS that trusts this very certificate, REALITY with the inbound's own public key.
func probeClientStream(server, full map[string]any, testClient map[string]any) (map[string]any, error) {
	client := map[string]any{}
	for k, v := range server {
		switch k {
		case "tlsSettings", "realitySettings", "sockopt":
		default:
			client[k] = v
		}
	}
	if _, ok := server["hysteriaSettings"]; ok {
		client["hysteriaSettings"] = map[string]any{"version": 2, "auth": testClient["auth"]}
	}
	fullTLS := childMap(full, "tlsSettings")
	switch server["security"] {
	case "tls":
		tls := childMap(server, "tlsSettings")
		leaf := probeLeafCertificate(tls)
		if leaf == nil {
			return nil, errors.New("no certificate to trust")
		}
		sni, _ := tls["serverName"].(string)
		if sni == "" && len(leaf.DNSNames) > 0 {
			sni = leaf.DNSNames[0]
		}
		sum := sha256.Sum256(leaf.Raw)
		// The pin stands in for CA trust, so a self-signed certificate passes like a real one.
		out := map[string]any{"serverName": sni, "pinnedPeerCertSha256": hex.EncodeToString(sum[:])}
		if alpn, ok := tls["alpn"]; ok {
			out["alpn"] = alpn
		}
		if fp, _ := childMap(fullTLS, "settings")["fingerprint"].(string); fp != "" {
			out["fingerprint"] = fp
		}
		client["tlsSettings"] = out
	case "reality":
		reality := childMap(server, "realitySettings")
		hints := childMap(childMap(full, "realitySettings"), "settings")
		publicKey, _ := hints["publicKey"].(string)
		if publicKey == "" {
			publicKey = realityPublicKey(reality["privateKey"])
		}
		names, _ := reality["serverNames"].([]any)
		ids, _ := reality["shortIds"].([]any)
		if publicKey == "" || len(names) == 0 {
			return nil, errors.New("reality keys incomplete")
		}
		shortID := ""
		if len(ids) > 0 {
			shortID, _ = ids[0].(string)
		}
		client["realitySettings"] = map[string]any{
			"serverName":  names[0],
			"publicKey":   publicKey,
			"shortId":     shortID,
			"fingerprint": firstNonEmptyString(stringOf(hints["fingerprint"]), "chrome"),
			"spiderX":     stringOf(hints["spiderX"]),
		}
	}
	return client, nil
}

func childMap(m map[string]any, key string) map[string]any {
	if m == nil {
		return map[string]any{}
	}
	child, _ := m[key].(map[string]any)
	if child == nil {
		return map[string]any{}
	}
	return child
}

func stringOf(v any) string {
	s, _ := v.(string)
	return s
}

func realityPublicKey(private any) string {
	raw, err := base64.RawURLEncoding.DecodeString(stringOf(private))
	if err != nil || len(raw) != curve25519.ScalarSize {
		return ""
	}
	pub, err := curve25519.X25519(raw, curve25519.Basepoint)
	if err != nil {
		return ""
	}
	return base64.RawURLEncoding.EncodeToString(pub)
}

func probeLeafCertificate(tls map[string]any) *x509.Certificate {
	certs, _ := tls["certificates"].([]any)
	for _, raw := range certs {
		entry, _ := raw.(map[string]any)
		if entry == nil || entry["usage"] == "issue" {
			continue
		}
		inline, _ := json.Marshal(entry["certificate"])
		if cert := loadLeafCertificate(stringOf(entry["certificateFile"]), inline); cert != nil {
			return cert
		}
	}
	return nil
}

// disableProxyProtocol drops PROXY-protocol expectations: the probe client dials the copy directly.
func disableProxyProtocol(stream map[string]any) {
	for key, value := range stream {
		if settings, ok := value.(map[string]any); ok && (strings.HasSuffix(key, "Settings") || key == "sockopt") {
			delete(settings, "acceptProxyProtocol")
		}
	}
}

// runProbe starts the throwaway core and fetches the probe URL through it; "" means it worked.
func runProbe(server xray.InboundConfig, client map[string]any) string {
	ports, release, err := reserveProbePorts(2)
	if err != nil {
		return ""
	}
	server.Port = ports[0]
	settings, _ := client["settings"].(map[string]any)
	settings["port"] = ports[0]
	socks := xray.InboundConfig{
		Listen:   json_util.RawMessage(`"127.0.0.1"`),
		Port:     ports[1],
		Protocol: "socks",
		Settings: json_util.RawMessage(`{"auth":"noauth","udp":false}`),
		Tag:      "probe-socks",
	}
	outbounds, _ := json.Marshal([]any{client, map[string]any{"tag": "direct", "protocol": "freedom"}})
	cfg := &xray.Config{
		LogConfig:       json_util.RawMessage(`{"loglevel":"warning"}`),
		InboundConfigs:  []xray.InboundConfig{server, socks},
		OutboundConfigs: outbounds,
		RouterConfig: json_util.RawMessage(`{"rules":[` +
			`{"type":"field","inboundTag":["probe-socks"],"outboundTag":"probe-client"},` +
			`{"type":"field","inboundTag":["probe-server"],"outboundTag":"direct"}]}`),
	}
	file, err := os.CreateTemp(config.GetBinFolderPath(), "xray_probe_*.json")
	if err != nil {
		release()
		return ""
	}
	path := file.Name()
	file.Close()
	defer os.Remove(path)

	proc := xray.NewTestProcess(cfg, path)
	release()
	if err := proc.Start(); err != nil {
		return "the test core did not start: " + err.Error()
	}
	defer func() {
		if proc.IsRunning() {
			_ = proc.Stop()
		}
	}()
	if !waitProbePort(proc, ports[1]) {
		return "the test core exited: " + proc.GetResult()
	}
	proxy, _ := url.Parse(fmt.Sprintf("socks5://127.0.0.1:%d", ports[1]))
	httpClient := &http.Client{Timeout: probeHTTPTimeout, Transport: &http.Transport{Proxy: http.ProxyURL(proxy)}}
	resp, err := probeGet(httpClient)
	if err != nil {
		detail := err.Error()
		if !proc.IsRunning() || proc.GetResult() != "" {
			detail += " (core: " + proc.GetResult() + ")"
		}
		return detail
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, resp.Body)
	if resp.StatusCode != http.StatusNoContent {
		return fmt.Sprintf("got HTTP %d instead of 204", resp.StatusCode)
	}
	return ""
}

func probeGet(client *http.Client) (*http.Response, error) {
	req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, probeURL, nil)
	if err != nil {
		return nil, err
	}
	return client.Do(req)
}

func reserveProbePorts(n int) ([]int, func(), error) {
	var listeners []net.Listener
	release := func() {
		for _, l := range listeners {
			l.Close()
		}
	}
	ports := make([]int, 0, n)
	for range n {
		l, err := (&net.ListenConfig{}).Listen(context.Background(), "tcp", "127.0.0.1:0")
		if err != nil {
			release()
			return nil, nil, err
		}
		listeners = append(listeners, l)
		ports = append(ports, l.Addr().(*net.TCPAddr).Port)
	}
	return ports, release, nil
}

func waitProbePort(proc *xray.Process, port int) bool {
	deadline := time.Now().Add(probeStartTimeout)
	for time.Now().Before(deadline) {
		if !proc.IsRunning() {
			return false
		}
		conn, err := (&net.Dialer{Timeout: 100 * time.Millisecond}).Dial("tcp", fmt.Sprintf("127.0.0.1:%d", port))
		if err == nil {
			conn.Close()
			return true
		}
		time.Sleep(50 * time.Millisecond)
	}
	return false
}
