package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"slices"
	"strings"
	"time"

	"github.com/mhsanaei/3x-ui/v3/internal/config"
	"github.com/mhsanaei/3x-ui/v3/internal/database"
	"github.com/mhsanaei/3x-ui/v3/internal/database/model"
	"github.com/mhsanaei/3x-ui/v3/internal/sub"
	"github.com/mhsanaei/3x-ui/v3/internal/web/service"
	"github.com/mhsanaei/3x-ui/v3/internal/xray"
)

// subCheckTargets are fetched through each config: one by name, resolved through the config's own
// DNS like a browser's request, one by IP, like a latency test that skips DNS.
var subCheckTargets = []string{"https://www.google.com/generate_204", "http://1.1.1.1/cdn-cgi/trace"}

// subCheck runs every JSON config a client's subscription returns as a real Xray client against the
// public endpoints and reports which locations carry traffic, the way the client app would use them.
func subCheck(who string) {
	if err := database.InitDB(config.GetDBPath()); err != nil {
		fmt.Println("open database failed:", err)
		os.Exit(1)
	}
	subID := who
	var record model.ClientRecord
	if err := database.GetDB().Where("email = ?", who).First(&record).Error; err == nil && record.SubID != "" {
		subID = record.SubID
	}
	settings := &service.SettingService{}
	host, _ := settings.GetSubDomain()
	if host == "" {
		host, _ = settings.GetWebDomain()
	}
	docs, err := sub.PreviewJson(settings, subID, host)
	if err != nil {
		fmt.Println("render subscription failed:", err)
		os.Exit(1)
	}
	if len(docs) == 0 {
		fmt.Printf("no configs for %q: check the client's email or subscription id\n", who)
		os.Exit(1)
	}
	failed := 0
	for i, doc := range docs {
		remark, verdict := subCheckDoc(json.RawMessage(doc.Config), i)
		fmt.Printf("%-32s %s\n", remark, verdict)
		if !strings.HasPrefix(verdict, "OK") {
			failed++
		}
	}
	fmt.Printf("\n%d of %d configs carry no traffic\n", failed, len(docs))
}

func subCheckDoc(raw json.RawMessage, index int) (string, string) {
	var cfg map[string]any
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return fmt.Sprintf("config %d", index+1), "FAIL unreadable config: " + err.Error()
	}
	remark, _ := cfg["remarks"].(string)
	if remark == "" {
		remark = fmt.Sprintf("config %d", index+1)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	listener, err := (&net.ListenConfig{}).Listen(ctx, "tcp", "127.0.0.1:0")
	if err != nil {
		return remark, "FAIL " + err.Error()
	}
	port := listener.Addr().(*net.TCPAddr).Port
	listener.Close()
	cfg["inbounds"] = []any{map[string]any{
		"listen": "127.0.0.1", "port": port, "protocol": "socks", "settings": map[string]any{"udp": true}, "tag": "mixed",
		"sniffing": map[string]any{"enabled": true, "destOverride": []string{"http", "tls"}},
	}}
	cfg["log"] = map[string]any{"loglevel": "info"}
	file, err := os.CreateTemp("", "x-ui-subcheck-*.json")
	if err != nil {
		return remark, "FAIL " + err.Error()
	}
	defer os.Remove(file.Name())
	if err := json.NewEncoder(file).Encode(cfg); err != nil {
		file.Close()
		return remark, "FAIL " + err.Error()
	}
	file.Close()

	var output bytes.Buffer
	cmd := exec.CommandContext(ctx, xray.GetBinaryPath(), "run", "-c", file.Name())
	cmd.Stdout, cmd.Stderr = &output, &output
	if err := cmd.Start(); err != nil {
		return remark, "FAIL xray did not start: " + err.Error()
	}
	defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	for start := time.Now(); time.Since(start) < 5*time.Second; time.Sleep(100 * time.Millisecond) {
		if conn, err := (&net.Dialer{Timeout: 200 * time.Millisecond}).DialContext(ctx, "tcp", fmt.Sprintf("127.0.0.1:%d", port)); err == nil {
			conn.Close()
			break
		}
	}
	proxy, _ := url.Parse(fmt.Sprintf("socks5h://127.0.0.1:%d", port))
	client := &http.Client{Timeout: 12 * time.Second, Transport: &http.Transport{Proxy: http.ProxyURL(proxy)}}
	var results []string
	ok := true
	for _, target := range subCheckTargets {
		started := time.Now()
		request, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
		if err != nil {
			return remark, "FAIL " + err.Error()
		}
		resp, err := client.Do(request)
		if err != nil {
			ok = false
			results = append(results, fmt.Sprintf("%s: %v", target, err))
			continue
		}
		resp.Body.Close()
		results = append(results, fmt.Sprintf("%s: HTTP %d in %dms", target, resp.StatusCode, time.Since(started).Milliseconds()))
	}
	verdict := "OK   " + strings.Join(results, "; ")
	if !ok {
		verdict = "FAIL " + strings.Join(results, "; ")
		if log := lastLines(output.String(), 4); log != "" {
			verdict += "\n     xray: " + log
		}
	}
	return remark, verdict
}

// lastLines keeps the last n lines of the core's log that explain a failure.
func lastLines(text string, n int) string {
	var lines []string
	for _, line := range strings.Split(strings.TrimSpace(text), "\n") {
		lower := strings.ToLower(line)
		if !strings.Contains(lower, "fail") && !strings.Contains(lower, "error") && !strings.Contains(lower, "reject") &&
			!strings.Contains(lower, "tls") && !strings.Contains(lower, "refused") && !strings.Contains(lower, "timeout") {
			continue
		}
		if i := strings.Index(line, "] "); i > 0 {
			line = line[i+2:]
		}
		if !slices.Contains(lines, line) {
			lines = append(lines, strings.TrimSpace(line))
		}
	}
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return strings.Join(lines, "\n     xray: ")
}
