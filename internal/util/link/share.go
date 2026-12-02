package link

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net"
	"net/url"
	"strconv"
	"strings"
)

// ShareLinkProtocols are the outbound protocols OutboundShareLink can express.
var ShareLinkProtocols = map[string]bool{
	"vless": true, "vmess": true, "trojan": true, "shadowsocks": true, "hysteria": true,
}

// OutboundShareLink is the inverse of ParseLink: it writes an Xray client outbound as the
// share link ParseLink reads back into the same outbound. remark becomes the link's name.
func OutboundShareLink(ob map[string]any, remark string) (string, error) {
	protocol, _ := ob["protocol"].(string)
	settings, _ := ob["settings"].(map[string]any)
	stream, _ := ob["streamSettings"].(map[string]any)
	if stream == nil {
		stream = map[string]any{}
	}
	server := shareServer(protocol, settings)
	address, _ := server["address"].(string)
	port := num(server["port"])
	if address == "" || port <= 0 {
		return "", fmt.Errorf("%s outbound has no server address", protocol)
	}
	hostPort := net.JoinHostPort(address, strconv.Itoa(port))
	fragment := ""
	if remark != "" {
		fragment = "#" + url.PathEscape(remark)
	}
	switch protocol {
	case "vless":
		params := streamParams(stream)
		params.Set("encryption", firstNonEmpty(shareString(server, "encryption"), "none"))
		if flow := shareString(server, "flow"); flow != "" {
			params.Set("flow", flow)
		}
		return "vless://" + url.PathEscape(shareString(server, "id")) + "@" + hostPort + "?" + params.Encode() + fragment, nil
	case "trojan":
		params := streamParams(stream)
		return "trojan://" + url.PathEscape(shareString(server, "password")) + "@" + hostPort + "?" + params.Encode() + fragment, nil
	case "shadowsocks":
		params := streamParams(stream)
		user := base64.RawURLEncoding.EncodeToString([]byte(shareString(server, "method") + ":" + shareString(server, "password")))
		query := ""
		if encoded := params.Encode(); encoded != "" {
			query = "?" + encoded
		}
		return "ss://" + user + "@" + hostPort + query + fragment, nil
	case "hysteria":
		params := url.Values{}
		applyTLSParams(params, stream)
		applyMaskParam(params, stream)
		auth := ""
		if hy, ok := stream["hysteriaSettings"].(map[string]any); ok {
			auth, _ = hy["auth"].(string)
		}
		return "hysteria2://" + url.PathEscape(auth) + "@" + hostPort + "?" + params.Encode() + fragment, nil
	case "vmess":
		return vmessShareLink(stream, server, address, port, remark)
	}
	return "", fmt.Errorf("a %s outbound has no share link form", protocol)
}

// shareServer flattens the two settings shapes Xray accepts: the flat
// {address, port, id, ...} form and the legacy vnext/servers list.
func shareServer(protocol string, settings map[string]any) map[string]any {
	if settings == nil {
		return map[string]any{}
	}
	if _, ok := settings["address"]; ok {
		return settings
	}
	for _, key := range []string{"vnext", "servers"} {
		list, _ := settings[key].([]any)
		if len(list) == 0 {
			continue
		}
		server, _ := list[0].(map[string]any)
		if server == nil {
			continue
		}
		flat := map[string]any{
			"address": server["address"], "port": server["port"],
			"password": server["password"], "method": server["method"],
		}
		if users, _ := server["users"].([]any); len(users) > 0 {
			if user, ok := users[0].(map[string]any); ok {
				for k, v := range user {
					flat[k] = v
				}
			}
		}
		return flat
	}
	return settings
}

func shareString(m map[string]any, key string) string {
	s, _ := m[key].(string)
	return s
}

// streamParams writes the type/security query the url-form links share (see applyTransport,
// applySecurity and applyFinalMask for the read side).
func streamParams(stream map[string]any) url.Values {
	params := url.Values{}
	network := firstNonEmpty(shareString(stream, "network"), "tcp")
	params.Set("type", network)
	settings, _ := stream[network+"Settings"].(map[string]any)
	if settings == nil {
		settings = map[string]any{}
	}
	switch network {
	case "ws", "httpupgrade":
		setNonEmpty(params, "host", shareString(settings, "host"))
		setNonEmpty(params, "path", shareString(settings, "path"))
	case "grpc":
		setNonEmpty(params, "serviceName", shareString(settings, "serviceName"))
		setNonEmpty(params, "authority", shareString(settings, "authority"))
		if multi, _ := settings["multiMode"].(bool); multi {
			params.Set("mode", "multi")
		}
	case "xhttp":
		setNonEmpty(params, "host", shareString(settings, "host"))
		setNonEmpty(params, "path", shareString(settings, "path"))
		setNonEmpty(params, "mode", shareString(settings, "mode"))
		extra := map[string]any{}
		for k, v := range settings {
			if k != "host" && k != "path" && k != "mode" {
				extra[k] = v
			}
		}
		if len(extra) > 0 {
			if b, err := json.Marshal(extra); err == nil {
				params.Set("extra", string(b))
			}
		}
	case "kcp":
		if mtu := num(settings["mtu"]); mtu > 0 {
			params.Set("mtu", strconv.Itoa(mtu))
		}
		if tti := num(settings["tti"]); tti > 0 {
			params.Set("tti", strconv.Itoa(tti))
		}
	case "tcp":
		if host, path, ok := tcpHTTPHeader(settings); ok {
			params.Set("headerType", "http")
			setNonEmpty(params, "host", host)
			setNonEmpty(params, "path", path)
		}
	}
	security := firstNonEmpty(shareString(stream, "security"), "none")
	params.Set("security", security)
	switch security {
	case "tls":
		applyTLSParams(params, stream)
	case "reality":
		reality, _ := stream["realitySettings"].(map[string]any)
		if reality != nil {
			setNonEmpty(params, "sni", shareString(reality, "serverName"))
			setNonEmpty(params, "fp", shareString(reality, "fingerprint"))
			setNonEmpty(params, "pbk", shareString(reality, "publicKey"))
			setNonEmpty(params, "sid", shareString(reality, "shortId"))
			setNonEmpty(params, "spx", shareString(reality, "spiderX"))
			setNonEmpty(params, "pqv", shareString(reality, "mldsa65Verify"))
		}
	}
	applyMaskParam(params, stream)
	return params
}

func applyTLSParams(params url.Values, stream map[string]any) {
	tls, _ := stream["tlsSettings"].(map[string]any)
	if tls == nil {
		return
	}
	setNonEmpty(params, "sni", shareString(tls, "serverName"))
	setNonEmpty(params, "fp", shareString(tls, "fingerprint"))
	setNonEmpty(params, "alpn", strings.Join(stringList(tls["alpn"]), ","))
	setNonEmpty(params, "ech", shareString(tls, "echConfigList"))
	setNonEmpty(params, "vcn", shareString(tls, "verifyPeerCertByName"))
	setNonEmpty(params, "pcs", strings.Join(stringList(tls["pinnedPeerCertSha256"]), ","))
	setNonEmpty(params, "cs", shareString(tls, "cipherSuites"))
}

// applyMaskParam carries finalmask whole as fm=; the reader prefers it over every legacy param.
func applyMaskParam(params url.Values, stream map[string]any) {
	mask, ok := stream["finalmask"].(map[string]any)
	if !ok || len(mask) == 0 {
		return
	}
	if b, err := json.Marshal(mask); err == nil {
		params.Set("fm", string(b))
	}
}

func tcpHTTPHeader(settings map[string]any) (host, path string, ok bool) {
	header, _ := settings["header"].(map[string]any)
	if header == nil || header["type"] != "http" {
		return "", "", false
	}
	request, _ := header["request"].(map[string]any)
	if request == nil {
		return "", "", true
	}
	path = strings.Join(stringList(request["path"]), ",")
	if headers, ok := request["headers"].(map[string]any); ok {
		host = strings.Join(stringList(headers["Host"]), ",")
	}
	return host, path, true
}

// stringList reads a JSON value that may be one string or a list of them.
func stringList(v any) []string {
	switch value := v.(type) {
	case string:
		if value == "" {
			return nil
		}
		return []string{value}
	case []any:
		out := make([]string, 0, len(value))
		for _, item := range value {
			if s, ok := item.(string); ok && s != "" {
				out = append(out, s)
			}
		}
		return out
	case []string:
		return value
	}
	return nil
}

func setNonEmpty(params url.Values, key, value string) {
	if value != "" {
		params.Set(key, value)
	}
}

// vmessShareLink writes the v2rayN JSON form parseVmess reads.
func vmessShareLink(stream, server map[string]any, address string, port int, remark string) (string, error) {
	network := firstNonEmpty(shareString(stream, "network"), "tcp")
	settings, _ := stream[network+"Settings"].(map[string]any)
	if settings == nil {
		settings = map[string]any{}
	}
	j := map[string]any{
		"v": "2", "ps": remark, "add": address, "port": port, "id": shareString(server, "id"),
		"aid": 0, "scy": firstNonEmpty(shareString(server, "security"), "auto"), "net": network,
		"type": "none", "host": "", "path": "", "tls": "",
	}
	switch network {
	case "ws", "httpupgrade":
		j["host"], j["path"] = shareString(settings, "host"), shareString(settings, "path")
	case "grpc":
		j["path"] = shareString(settings, "serviceName")
		j["authority"] = shareString(settings, "authority")
		if multi, _ := settings["multiMode"].(bool); multi {
			j["type"] = "multi"
		}
	case "xhttp":
		j["host"], j["path"] = shareString(settings, "host"), shareString(settings, "path")
		j["mode"] = shareString(settings, "mode")
		for _, k := range vmessXhttpKeys {
			if v, ok := settings[k]; ok {
				j[k] = v
			}
		}
	case "kcp":
		j["mtu"], j["tti"] = num(settings["mtu"]), num(settings["tti"])
	case "tcp":
		if host, path, ok := tcpHTTPHeader(settings); ok {
			j["type"], j["host"], j["path"] = "http", host, path
		}
	}
	if shareString(stream, "security") == "tls" {
		j["tls"] = "tls"
		if tls, ok := stream["tlsSettings"].(map[string]any); ok {
			j["sni"] = shareString(tls, "serverName")
			j["fp"] = shareString(tls, "fingerprint")
			j["alpn"] = strings.Join(stringList(tls["alpn"]), ",")
			j["ech"] = shareString(tls, "echConfigList")
			j["vcn"] = shareString(tls, "verifyPeerCertByName")
			j["pcs"] = strings.Join(stringList(tls["pinnedPeerCertSha256"]), ",")
			j["cs"] = shareString(tls, "cipherSuites")
		}
	}
	if mask, ok := stream["finalmask"].(map[string]any); ok && len(mask) > 0 {
		if b, err := json.Marshal(mask); err == nil {
			j["fm"] = string(b)
		}
	}
	b, err := json.Marshal(j)
	if err != nil {
		return "", err
	}
	return "vmess://" + base64.StdEncoding.EncodeToString(b), nil
}
