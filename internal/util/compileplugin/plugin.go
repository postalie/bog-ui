package compileplugin

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os/exec"
	"path/filepath"
	"slices"
	"time"
)

type Manifest struct {
	ID         string   `json:"id"`
	Enabled    bool     `json:"enabled"`
	Executable string   `json:"executable"`
	Args       []string `json:"args"`
	Hooks      []string `json:"hooks"`
}

func Parse(raw string) ([]Manifest, error) {
	if raw == "" {
		return nil, nil
	}
	var manifests []Manifest
	decoder := json.NewDecoder(bytes.NewBufferString(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&manifests); err != nil {
		return nil, err
	}
	var extra any
	if decoder.Decode(&extra) != io.EOF {
		return nil, fmt.Errorf("plugin manifests must contain one JSON array")
	}
	if len(manifests) > 32 {
		return nil, fmt.Errorf("at most 32 compile plugins are supported")
	}
	seen := map[string]bool{}
	for _, manifest := range manifests {
		if manifest.ID == "" || seen[manifest.ID] || !filepath.IsAbs(manifest.Executable) {
			return nil, fmt.Errorf("plugins need unique IDs and absolute executable paths")
		}
		seen[manifest.ID] = true
		for _, hook := range manifest.Hooks {
			if hook != "server.compile" && hook != "subscription.compile" {
				return nil, fmt.Errorf("unknown plugin hook %s", hook)
			}
		}
	}
	return manifests, nil
}

type limitedBuffer struct {
	bytes.Buffer
	remaining int
}

func (buffer *limitedBuffer) Write(data []byte) (int, error) {
	size := len(data)
	if len(data) > buffer.remaining {
		data = data[:buffer.remaining]
	}
	_, _ = buffer.Buffer.Write(data)
	buffer.remaining -= len(data)
	return size, nil
}

var slots = make(chan struct{}, 4)

func Transform(ctx context.Context, raw []byte, manifests string, hook string) ([]byte, error) {
	plugins, err := Parse(manifests)
	if err != nil {
		return nil, err
	}
	for _, plugin := range plugins {
		if !plugin.Enabled || !slices.Contains(plugin.Hooks, hook) {
			continue
		}
		var config map[string]any
		if err := json.Unmarshal(raw, &config); err != nil || config == nil {
			return nil, fmt.Errorf("plugin input must be an object")
		}
		input, err := json.Marshal(map[string]any{"apiVersion": 1, "hook": hook, "config": config})
		if err != nil {
			return nil, err
		}
		select {
		case slots <- struct{}{}:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		pluginCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		command := exec.CommandContext(pluginCtx, plugin.Executable, plugin.Args...)
		command.Stdin = bytes.NewReader(input)
		output := &limitedBuffer{remaining: 4 << 20}
		stderr := &limitedBuffer{remaining: 4096}
		command.Stdout = output
		command.Stderr = stderr
		err = command.Run()
		cancel()
		<-slots
		if err != nil {
			return nil, fmt.Errorf("plugin %s failed: %w", plugin.ID, err)
		}
		if output.remaining == 0 {
			return nil, fmt.Errorf("plugin %s exceeded output limit", plugin.ID)
		}
		var response struct {
			APIVersion int             `json:"apiVersion"`
			Config     json.RawMessage `json:"config"`
		}
		if err := json.Unmarshal(output.Bytes(), &response); err != nil || response.APIVersion != 1 {
			return nil, fmt.Errorf("plugin %s returned an invalid response", plugin.ID)
		}
		if err := json.Unmarshal(response.Config, &config); err != nil || config == nil {
			return nil, fmt.Errorf("plugin %s returned a non-object configuration", plugin.ID)
		}
		raw = response.Config
	}
	return raw, nil
}
