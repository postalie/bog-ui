#!/usr/bin/env python3
"""bog netdiag: finds where a VPN connection breaks, step by step, from the device it runs on.

Run it on the phone or computer that has the problem (Android: Termux, `pkg install python`):

    python bog_netdiag.py

With no arguments it takes the link from SUBSCRIPTION below, else from the clipboard, else asks.

It reads the subscription (JSON or links), then for every location checks DNS, TCP, TLS and real
traffic through Xray, compares with direct control downloads, and writes a report file to share.
Only the Python standard library is used. Xray is downloaded from GitHub unless --xray is given.
"""

import argparse
import base64
import datetime
import json
import os
import platform
import shutil
import socket
import ssl
import stat
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request
import zipfile

# Paste the subscription link here once and the script needs no arguments or input at all.
SUBSCRIPTION = ""

VERSION = "1.1"
UA = "bog-netdiag/" + VERSION

# Direct control targets: a Russian site (should always work), a foreign hosting provider (what
# TSPU throttles), and a CDN; the proxy tests fetch the same kinds of resources through each location.
CONTROL_RU_SMALL = "https://ya.ru/"
CONTROL_RU_LARGE = "https://mirror.yandex.ru/ubuntu/ls-lR.gz"
CONTROL_FOREIGN_LARGE = "https://fsn1-speed.hetzner.com/100MB.bin"
CONTROL_CDN_LARGE = "https://speed.cloudflare.com/__down?bytes=3000000"
PROXY_SMALL = ["http://www.gstatic.com/generate_204", "https://www.google.com/generate_204"]
PROXY_MEDIUM = "https://speed.cloudflare.com/__down?bytes=262144"
PROXY_LARGE = [CONTROL_FOREIGN_LARGE, CONTROL_CDN_LARGE]

FREEZE_LOW, FREEZE_HIGH = 6 * 1024, 64 * 1024
EXTRA_URLS = []

OUT = []


def say(text=""):
    print(text, flush=True)
    OUT.append(text)


def ok(text):
    say("  [OK]   " + text)


def bad(text):
    say("  [FAIL] " + text)


def info(text):
    say("         " + text)


def warn(text):
    say("  [!]    " + text)


def section(title):
    say()
    say("=" * 72)
    say(title)
    say("=" * 72)


def mask(value, keep=4):
    value = str(value)
    return value if len(value) <= keep * 2 else value[:keep] + "…" + value[-2:]


def mask_ip(ip):
    if ":" in ip:
        return ":".join(ip.split(":")[:3]) + ":…"
    parts = ip.split(".")
    return ".".join(parts[:3] + ["x"]) if len(parts) == 4 else ip


def kb(n):
    return f"{n / 1024:.1f} КБ" if n < 1024 * 1024 else f"{n / 1024 / 1024:.2f} МБ"


# ---------------------------------------------------------------- HTTP over a socket (direct or SOCKS)

class FetchResult:
    def __init__(self):
        self.status = None
        self.bytes = 0
        self.t_connect = None
        self.t_tls = None
        self.t_first = None
        self.duration = None
        self.stalled_at = None
        self.error = None
        self.timeline = []

    @property
    def ok(self):
        return self.error is None and self.status is not None and self.stalled_at is None

    def speed(self):
        if not self.duration or not self.bytes or self.t_first is None:
            return 0
        span = max(self.duration - self.t_first, 0.001)
        return self.bytes / span

    def describe(self):
        parts = []
        if self.t_connect is not None:
            parts.append(f"соединение {self.t_connect * 1000:.0f} мс")
        if self.t_tls is not None:
            parts.append(f"TLS {self.t_tls * 1000:.0f} мс")
        if self.t_first is not None:
            parts.append(f"первый байт {self.t_first * 1000:.0f} мс")
        if self.status is not None:
            parts.append(f"HTTP {self.status}")
        parts.append(f"получено {kb(self.bytes)}")
        if self.speed():
            parts.append(f"{self.speed() * 8 / 1e6:.2f} Мбит/с")
        if self.stalled_at is not None:
            parts.append(f"ЗАВИСЛО на {kb(self.stalled_at)}")
        if self.error:
            parts.append(f"ошибка: {self.error}")
        return ", ".join(parts)


def recv_exact(sock, n):
    data = b""
    while len(data) < n:
        chunk = sock.recv(n - len(data))
        if not chunk:
            raise ConnectionError("соединение закрыто посреди ответа SOCKS")
        data += chunk
    return data


def socks5_connect(port, host, dport, timeout):
    sock = socket.create_connection(("127.0.0.1", port), timeout=timeout)
    sock.sendall(b"\x05\x01\x00")
    if recv_exact(sock, 2) != b"\x05\x00":
        raise ConnectionError("SOCKS отказал в приветствии")
    name = host.encode()
    sock.sendall(b"\x05\x01\x00\x03" + bytes([len(name)]) + name + struct.pack(">H", dport))
    head = recv_exact(sock, 4)
    if head[1] != 0:
        raise ConnectionError(f"SOCKS вернул код {head[1]}")
    skip = {1: 4, 3: None, 4: 16}[head[3]]
    if skip is None:
        skip = recv_exact(sock, 1)[0]
    recv_exact(sock, skip + 2)
    return sock


def fetch(url, socks_port=None, max_bytes=3_000_000, timeout=15, stall=8):
    """GET url, recording every phase, how many bytes arrived when, and whether the flow froze."""
    r = FetchResult()
    parts = urllib.parse.urlsplit(url)
    host = parts.hostname
    port = parts.port or (443 if parts.scheme == "https" else 80)
    path = (parts.path or "/") + (("?" + parts.query) if parts.query else "")
    t0 = time.monotonic()
    sock = None
    try:
        if socks_port:
            sock = socks5_connect(socks_port, host, port, timeout)
        else:
            sock = socket.create_connection((host, port), timeout=timeout)
        r.t_connect = time.monotonic() - t0
        if parts.scheme == "https":
            ctx = ssl.create_default_context()
            ctx.set_alpn_protocols(["http/1.1"])
            sock = ctx.wrap_socket(sock, server_hostname=host)
            r.t_tls = time.monotonic() - t0
        request = (f"GET {path} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: Mozilla/5.0 ({UA})\r\n"
                   "Accept: */*\r\nConnection: close\r\n\r\n")
        sock.sendall(request.encode())
        sock.settimeout(1.0)
        header = b""
        last = time.monotonic()
        mark = 0
        while r.bytes < max_bytes:
            now = time.monotonic()
            if now - t0 > timeout + 30:
                break
            try:
                chunk = sock.recv(65536)
            except socket.timeout:
                if now - last > stall:
                    r.stalled_at = r.bytes
                    break
                continue
            if not chunk:
                break
            now = time.monotonic()
            last = now
            if r.t_first is None:
                r.t_first = now - t0
            if r.status is None:
                header += chunk
                if b"\r\n\r\n" in header:
                    head, _, body = header.partition(b"\r\n\r\n")
                    try:
                        r.status = int(head.split(b" ", 2)[1])
                    except (IndexError, ValueError):
                        r.status = -1
                    r.bytes += len(body)
                continue
            r.bytes += len(chunk)
            if r.bytes - mark >= 16 * 1024 or r.bytes < 64 * 1024:
                r.timeline.append((round(now - t0, 2), r.bytes))
                mark = r.bytes
    except ssl.SSLCertVerificationError as e:
        r.error = "сертификат не прошёл проверку: " + str(e.verify_message or e)
    except ssl.SSLError as e:
        r.error = "TLS: " + str(e)
    except (socket.timeout, TimeoutError):
        r.error = "таймаут"
    except OSError as e:
        r.error = f"{type(e).__name__}: {e}"
    finally:
        r.duration = time.monotonic() - t0
        if sock:
            try:
                sock.close()
            except OSError:
                pass
    if r.stalled_at is None and r.error is None and r.status is None:
        r.error = "сервер закрыл соединение без ответа"
    return r


def freeze_verdict(r):
    if r.stalled_at is not None and FREEZE_LOW <= r.stalled_at <= FREEZE_HIGH:
        return f"поток замер после {kb(r.stalled_at)} — типичная «заморозка» ТСПУ (обычно на 15–20 КБ)"
    if r.stalled_at is not None:
        return f"поток замер после {kb(r.stalled_at)}"
    return None


# ---------------------------------------------------------------- DNS, TCP, TLS stages

def doh(name, server):
    urls = {
        "Cloudflare DoH": f"https://1.1.1.1/dns-query?name={name}&type=A",
        "Google DoH": f"https://dns.google/resolve?name={name}&type=A",
    }
    req = urllib.request.Request(urls[server], headers={"accept": "application/dns-json", "User-Agent": UA})
    with urllib.request.urlopen(req, timeout=8) as resp:
        data = json.load(resp)
    return sorted({a["data"] for a in data.get("Answer", []) if a.get("type") == 1})


def stage_dns(host):
    try:
        socket.inet_pton(socket.AF_INET6 if ":" in host else socket.AF_INET, host)
        ok(f"адрес задан IP {mask_ip(host)}, DNS не нужен")
        return [host]
    except OSError:
        pass
    t0 = time.monotonic()
    try:
        system = sorted({ai[4][0] for ai in socket.getaddrinfo(host, 443, proto=socket.IPPROTO_TCP)})
        ok(f"системный DNS: {', '.join(mask_ip(i) for i in system)} за {(time.monotonic() - t0) * 1000:.0f} мс")
    except OSError as e:
        bad(f"системный DNS не нашёл {host}: {e}")
        system = []
    for server in ("Cloudflare DoH", "Google DoH"):
        try:
            answer = doh(host, server)
            v4 = [i for i in system if ":" not in i]
            same = set(answer) == set(v4) if v4 else None
            note = "" if same in (None, True) else "  ← НЕ совпадает с системным DNS: возможна подмена DNS"
            info(f"{server}: {', '.join(mask_ip(i) for i in answer) or 'нет записей'}{note}")
            if not system and answer:
                system = answer
        except Exception as e:
            info(f"{server}: недоступен ({type(e).__name__})")
    return system


def stage_tcp(ip, port):
    times, errors = [], []
    for _ in range(3):
        t0 = time.monotonic()
        try:
            with socket.create_connection((ip, port), timeout=6):
                times.append((time.monotonic() - t0) * 1000)
        except OSError as e:
            errors.append(f"{type(e).__name__}: {e}")
    if times:
        ok(f"TCP {mask_ip(ip)}:{port}: {len(times)}/3 попыток, {min(times):.0f}–{max(times):.0f} мс")
        return True
    bad(f"TCP {mask_ip(ip)}:{port}: не соединяется ({errors[-1]}) — IP или порт недоступен/заблокирован")
    return False


def tls_probe(ip, port, sni, verify=True, timeout=8):
    ctx = ssl.create_default_context()
    if not verify:
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
    ctx.set_alpn_protocols(["h2", "http/1.1"])
    t0 = time.monotonic()
    with socket.create_connection((ip, port), timeout=timeout) as raw:
        with ctx.wrap_socket(raw, server_hostname=sni) as s:
            elapsed = (time.monotonic() - t0) * 1000
            cert = s.getpeercert() if verify else {}
            return {"ms": elapsed, "version": s.version(), "alpn": s.selected_alpn_protocol(),
                    "subject": dict(x[0] for x in cert.get("subject", [])).get("commonName", ""),
                    "until": cert.get("notAfter", "")}


def stage_tls(ip, port, sni, security):
    if security not in ("tls", "reality"):
        info(f"шифрование «{security or 'none'}»: TLS-этап пропущен")
        return True
    label = "REALITY (маскировка под " + sni + ")" if security == "reality" else "TLS"
    try:
        r = tls_probe(ip, port, sni, verify=True)
        ok(f"{label}: рукопожатие {r['ms']:.0f} мс, {r['version']}, ALPN {r['alpn']}, сертификат {r['subject'] or sni} до {r['until']}")
        passed = True
    except ssl.SSLCertVerificationError as e:
        bad(f"{label}: сертификат не принимается: {e.verify_message} — клиент с проверкой сертификата не подключится")
        passed = False
    except ssl.SSLError as e:
        bad(f"{label}: TLS оборвался: {e} — сброс посреди рукопожатия часто означает блокировку по SNI")
        passed = False
    except OSError as e:
        bad(f"{label}: {type(e).__name__}: {e}")
        passed = False
    # The same IP with a neutral name: if only our SNI fails, the filter keys on the name.
    try:
        r = tls_probe(ip, port, "www.microsoft.com", verify=False)
        info(f"тот же IP с нейтральным SNI www.microsoft.com: рукопожатие проходит ({r['ms']:.0f} мс)")
        if not passed:
            warn("с нашим SNI не проходит, с нейтральным проходит → фильтр по имени домена (SNI)")
    except Exception as e:
        info(f"тот же IP с нейтральным SNI: {type(e).__name__} {e}")
    return passed


# ---------------------------------------------------------------- subscription → Xray configs

def b64decode_loose(text):
    text = text.strip().replace("-", "+").replace("_", "/")
    return base64.b64decode(text + "=" * (-len(text) % 4))


def parse_subscription(content):
    """Returns a list of (remark, xray_config_dict)."""
    text = content.strip()
    try:
        data = json.loads(text)
        docs = data if isinstance(data, list) else [data]
        if docs and all(isinstance(d, dict) and "outbounds" in d for d in docs):
            return [(d.get("remarks") or f"конфиг {i + 1}", d) for i, d in enumerate(docs)]
    except ValueError:
        pass
    if "://" not in text:
        try:
            text = b64decode_loose(text).decode("utf-8", "replace")
        except Exception:
            pass
    configs = []
    for line in text.splitlines():
        line = line.strip()
        if not line or "://" not in line:
            continue
        try:
            remark, outbound = link_to_outbound(line)
        except Exception as e:
            say(f"  пропускаю ссылку ({type(e).__name__}: {e}): {line[:40]}…")
            continue
        configs.append((remark, {"remarks": remark, "outbounds": [outbound, {"tag": "direct", "protocol": "freedom"}],
                                 "routing": {"rules": [{"type": "field", "network": "tcp,udp", "outboundTag": "proxy"}]}}))
    return configs


def stream_from_params(q, security):
    get = lambda k, d="": (q.get(k) or [d])[0]
    network = get("type", "tcp")
    stream = {"network": network, "security": security}
    sni = get("sni") or get("host")
    if security == "tls":
        tls = {"serverName": sni, "fingerprint": get("fp", "chrome")}
        if get("alpn"):
            tls["alpn"] = get("alpn").split(",")
        stream["tlsSettings"] = tls
    elif security == "reality":
        stream["realitySettings"] = {"serverName": sni, "fingerprint": get("fp", "chrome"), "publicKey": get("pbk"),
                                     "shortId": get("sid"), "spiderX": get("spx")}
    if network == "ws":
        stream["wsSettings"] = {"path": get("path", "/"), "headers": {"Host": get("host")}}
    elif network == "grpc":
        stream["grpcSettings"] = {"serviceName": get("serviceName"), "multiMode": get("mode") == "multi"}
    elif network in ("xhttp", "splithttp"):
        stream["network"] = "xhttp"
        stream["xhttpSettings"] = {"path": get("path", "/"), "host": get("host"), "mode": get("mode", "auto")}
    elif network == "httpupgrade":
        stream["httpupgradeSettings"] = {"path": get("path", "/"), "host": get("host")}
    elif network == "tcp" and get("headerType") == "http":
        stream["tcpSettings"] = {"header": {"type": "http", "request": {"path": [get("path", "/")], "headers": {"Host": [get("host")]}}}}
    return stream


def link_to_outbound(link):
    scheme = link.split("://", 1)[0].lower()
    if scheme == "vmess":
        v = json.loads(b64decode_loose(link[8:]).decode())
        q = {"type": [v.get("net", "tcp")], "sni": [v.get("sni") or v.get("host", "")], "host": [v.get("host", "")],
             "path": [v.get("path", "/")], "fp": [v.get("fp", "chrome")], "alpn": [v.get("alpn", "")]}
        security = v.get("tls") or "none"
        return v.get("ps", "vmess"), {"tag": "proxy", "protocol": "vmess",
                                      "settings": {"vnext": [{"address": v["add"], "port": int(v["port"]),
                                                              "users": [{"id": v["id"], "security": v.get("scy", "auto")}]}]},
                                      "streamSettings": stream_from_params(q, security)}
    u = urllib.parse.urlsplit(link)
    q = urllib.parse.parse_qs(u.query)
    remark = urllib.parse.unquote(u.fragment) or scheme
    security = (q.get("security") or ["none"])[0]
    if scheme == "vless":
        user = {"id": urllib.parse.unquote(u.username), "encryption": (q.get("encryption") or ["none"])[0],
                "flow": (q.get("flow") or [""])[0]}
        return remark, {"tag": "proxy", "protocol": "vless",
                        "settings": {"vnext": [{"address": u.hostname, "port": u.port, "users": [user]}]},
                        "streamSettings": stream_from_params(q, security)}
    if scheme == "trojan":
        return remark, {"tag": "proxy", "protocol": "trojan",
                        "settings": {"servers": [{"address": u.hostname, "port": u.port, "password": urllib.parse.unquote(u.username)}]},
                        "streamSettings": stream_from_params(q, security if security != "none" else "tls")}
    if scheme == "ss":
        userinfo = urllib.parse.unquote(u.username or "")
        if ":" not in userinfo:
            userinfo = b64decode_loose(userinfo).decode()
        method, password = userinfo.split(":", 1)
        return remark, {"tag": "proxy", "protocol": "shadowsocks",
                        "settings": {"servers": [{"address": u.hostname, "port": u.port, "method": method, "password": password}]},
                        "streamSettings": stream_from_params(q, security)}
    raise ValueError(f"схема {scheme} не поддерживается")


def endpoints_of(config):
    """(protocol, address, port, security, sni, flow, network) of each proxy outbound in a config."""
    result = []
    for ob in config.get("outbounds", []):
        proto = ob.get("protocol")
        if proto not in ("vless", "vmess", "trojan", "shadowsocks"):
            continue
        s = ob.get("settings", {})
        server = (s.get("vnext") or s.get("servers") or [s])[0]
        users = server.get("users") or [s]
        stream = ob.get("streamSettings", {})
        security = stream.get("security", "none")
        sni = (stream.get("tlsSettings") or {}).get("serverName") or (stream.get("realitySettings") or {}).get("serverName") or ""
        result.append({"protocol": proto, "address": server.get("address"), "port": int(server.get("port") or 0),
                       "security": security, "sni": sni or server.get("address"), "flow": users[0].get("flow", ""),
                       "network": stream.get("network", "tcp"), "id": users[0].get("id") or server.get("password") or ""})
    return result


# ---------------------------------------------------------------- Xray

def platform_asset():
    machine = platform.machine().lower()
    arm = machine in ("aarch64", "arm64", "armv8l")
    android = "ANDROID_ROOT" in os.environ or "com.termux" in os.environ.get("PREFIX", "")
    if android:
        return "Xray-android-arm64-v8a.zip" if arm else "Xray-android-amd64.zip"
    if sys.platform.startswith("linux"):
        return "Xray-linux-arm64-v8a.zip" if arm else "Xray-linux-64.zip"
    if sys.platform == "darwin":
        return "Xray-macos-arm64-v8a.zip" if arm else "Xray-macos-64.zip"
    if sys.platform.startswith("win"):
        return "Xray-windows-arm64-v8a.zip" if arm else "Xray-windows-64.zip"
    return None


def find_xray(explicit):
    if explicit:
        return explicit if os.path.exists(explicit) else None
    name = "xray.exe" if sys.platform.startswith("win") else "xray"
    here = os.path.join(os.path.dirname(os.path.abspath(__file__)), "xray-bin", name)
    if os.path.exists(here):
        return here
    found = shutil.which("xray")
    if found:
        return found
    asset = platform_asset()
    if not asset or sys.platform == "ios" or "iPhone" in platform.platform():
        return None
    say(f"  скачиваю Xray ({asset}) с GitHub…")
    try:
        req = urllib.request.Request("https://api.github.com/repos/XTLS/Xray-core/releases/latest", headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=20) as resp:
            release = json.load(resp)
        url = next(a["browser_download_url"] for a in release["assets"] if a["name"] == asset)
        target = os.path.dirname(here)
        os.makedirs(target, exist_ok=True)
        archive = os.path.join(target, asset)
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=120) as resp, open(archive, "wb") as f:
            shutil.copyfileobj(resp, f)
        with zipfile.ZipFile(archive) as z:
            z.extractall(target)
        os.chmod(here, os.stat(here).st_mode | stat.S_IEXEC)
        say(f"  Xray {release.get('tag_name', '')} готов: {here}")
        return here
    except Exception as e:
        warn(f"не удалось скачать Xray ({type(e).__name__}: {e}); тесты трафика через VPN будут пропущены")
        warn("можно скачать Xray вручную и указать путь: --xray /путь/к/xray")
        return None


class XrayRun:
    def __init__(self, xray, config):
        self.port = free_port()
        cfg = dict(config)
        cfg["inbounds"] = [{"listen": "127.0.0.1", "port": self.port, "protocol": "socks", "tag": "mixed",
                            "settings": {"udp": True}, "sniffing": {"enabled": True, "destOverride": ["http", "tls"]}}]
        cfg["log"] = {"loglevel": "info"}
        self.file = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False)
        json.dump(cfg, self.file)
        self.file.close()
        self.lines = []
        self.proc = subprocess.Popen([xray, "run", "-c", self.file.name], stdout=subprocess.PIPE,
                                     stderr=subprocess.STDOUT, text=True, errors="replace",
                                     cwd=os.path.dirname(xray))
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        for line in self.proc.stdout:
            self.lines.append(line.rstrip())

    def ready(self):
        for _ in range(60):
            if self.proc.poll() is not None:
                return False
            try:
                with socket.create_connection(("127.0.0.1", self.port), timeout=0.2):
                    return True
            except OSError:
                time.sleep(0.1)
        return False

    def errors(self, n=6):
        keys = ("fail", "error", "reject", "refused", "timeout", "reset", "tls", "eof", "closed")
        picked = []
        for line in self.lines:
            low = line.lower()
            if any(k in low for k in keys) and "accepted" not in low:
                text = line.split("] ", 1)[-1]
                if text not in picked:
                    picked.append(text)
        return picked[-n:]

    def stop(self):
        try:
            self.proc.kill()
            self.proc.wait(timeout=3)
        except Exception:
            pass
        try:
            os.unlink(self.file.name)
        except OSError:
            pass


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


# ---------------------------------------------------------------- main flow

def network_info():
    section("1. Сеть этого устройства")
    say(f"  время: {datetime.datetime.now().isoformat(timespec='seconds')}, Python {platform.python_version()}, {platform.platform()}")
    try:
        req = urllib.request.Request("http://ip-api.com/json/?fields=status,country,regionName,city,isp,org,as,mobile,proxy,hosting,query",
                                     headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=8) as resp:
            d = json.load(resp)
        ok(f"внешний IP {mask_ip(d.get('query', ''))}, {d.get('country')} / {d.get('regionName')} / {d.get('city')}")
        info(f"оператор: {d.get('isp')} ({d.get('as')}), мобильная сеть: {'да' if d.get('mobile') else 'нет'}")
        return d
    except Exception as e:
        warn(f"не удалось узнать оператора ({type(e).__name__})")
        return {}


def controls():
    section("2. Контроль без VPN: что режет сама сеть")
    results = {}
    for label, url, size in [("российский сайт (ya.ru)", CONTROL_RU_SMALL, 300_000),
                             ("российский файл (mirror.yandex.ru)", CONTROL_RU_LARGE, 2_000_000),
                             ("зарубежный хостинг Hetzner (как наши серверы)", CONTROL_FOREIGN_LARGE, 2_000_000),
                             ("Cloudflare", CONTROL_CDN_LARGE, 2_000_000)]:
        r = fetch(url, max_bytes=size, timeout=15, stall=8)
        results[label] = r
        (ok if r.ok else bad)(f"{label}: {r.describe()}")
        if freeze_verdict(r):
            warn(freeze_verdict(r))
    return results


def test_location(index, total, remark, config, xray, quick):
    section(f"3.{index}. Локация {index}/{total}: {remark}")
    report = {"remark": remark, "stages": {}}
    eps = endpoints_of(config)
    if not eps:
        warn("в конфиге нет VLESS/VMess/Trojan/Shadowsocks — проверяю только трафиком")
    for ep in eps[:3]:
        say(f"  сервер: {ep['protocol']} {ep['address']}:{ep['port']}, транспорт {ep['network']}, защита {ep['security']}, "
            f"SNI {ep['sni']}, flow «{ep['flow'] or '-'}», id {mask(ep['id'])}")
        say("  — DNS")
        ips = stage_dns(ep["address"])
        report["stages"]["dns"] = bool(ips)
        if not ips:
            continue
        say("  — TCP")
        tcp_ok = any(stage_tcp(ip, ep["port"]) for ip in ips[:2])
        report["stages"]["tcp"] = tcp_ok
        if not tcp_ok:
            continue
        say("  — TLS")
        report["stages"]["tls"] = stage_tls(ips[0], ep["port"], ep["sni"], ep["security"])
    say("  — Трафик через VPN (Xray)")
    if not xray:
        warn("Xray недоступен — этап пропущен")
        return report
    run = XrayRun(xray, config)
    try:
        if not run.ready():
            bad("Xray не запустился с этим конфигом:")
            for line in run.lines[-6:]:
                info(line)
            report["stages"]["xray"] = False
            return report
        traffic = []
        for url in EXTRA_URLS:
            r = fetch(url, socks_port=run.port, max_bytes=3_000_000, timeout=20, stall=8)
            traffic.append(("extra", url, r))
            (ok if r.ok else bad)(f"ваш адрес {url}: {r.describe()}")
            if freeze_verdict(r):
                warn(freeze_verdict(r))
        for url in PROXY_SMALL:
            r = fetch(url, socks_port=run.port, max_bytes=100_000, timeout=12, stall=8)
            traffic.append(("small", url, r))
            (ok if r.ok else bad)(f"маленький запрос {url}: {r.describe()}")
        if not quick:
            r = fetch(PROXY_MEDIUM, socks_port=run.port, max_bytes=262_144, timeout=15, stall=8)
            traffic.append(("medium", PROXY_MEDIUM, r))
            (ok if r.ok else bad)(f"средняя загрузка 256 КБ: {r.describe()}")
            if freeze_verdict(r):
                warn(freeze_verdict(r))
            for url in PROXY_LARGE:
                r = fetch(url, socks_port=run.port, max_bytes=3_000_000, timeout=25, stall=8)
                traffic.append(("large", url, r))
                (ok if r.ok else bad)(f"большая загрузка {urllib.parse.urlsplit(url).hostname}: {r.describe()}")
                if freeze_verdict(r):
                    warn(freeze_verdict(r))
                if r.timeline:
                    info("ход загрузки (сек → байт): " + ", ".join(f"{t}s→{kb(b)}" for t, b in r.timeline[:12]))
        report["traffic"] = traffic
        errors = run.errors()
        if errors and not all(r.ok for _, _, r in traffic):
            info("что говорит Xray:")
            for line in errors:
                info("  " + (line if len(line) <= 220 else "…" + line[-215:]))
    finally:
        run.stop()
    return report


def summary(net, ctrl, reports):
    section("4. Вывод")
    foreign = ctrl.get("зарубежный хостинг Hetzner (как наши серверы)")
    ru = ctrl.get("российский файл (mirror.yandex.ru)")
    network_freezes_foreign = bool(foreign and freeze_verdict(foreign)) and bool(ru and ru.ok)
    if network_freezes_foreign:
        warn("Сеть сама замораживает соединения с зарубежными хостингами (Hetzner завис, российский файл скачался).")
        info("Это фильтрация оператора (ТСПУ), не ошибка серверов. Помогает вход через российский сервер (мост)")
        info("или транспорт, дробящий трафик на короткие соединения (XHTTP), иногда — фрагментация TLS в клиенте.")
    elif not reports:
        bad_ctrl = [label for label, r in ctrl.items() if not r.ok]
        (warn if bad_ctrl else ok)("без VPN не прошло: " + ", ".join(bad_ctrl) if bad_ctrl else "сеть без VPN работает нормально")
    for rep in reports:
        st = rep["stages"]
        traffic = rep.get("traffic", [])
        small_ok = any(k == "small" and r.ok for k, _, r in traffic)
        big = [r for k, _, r in traffic if k in ("medium", "large")]
        frozen = [r for r in big if freeze_verdict(r)]
        if st.get("dns") is False:
            verdict = "не резолвится адрес сервера (DNS)"
        elif st.get("tcp") is False:
            verdict = "IP/порт сервера недоступен — блокировка по IP или сервер выключен"
        elif st.get("tls") is False:
            verdict = "рвётся на TLS — блокировка по SNI или неверный сертификат"
        elif st.get("xray") is False:
            verdict = "конфиг не запускается в Xray"
        elif not traffic:
            verdict = "трафик не проверялся (нет Xray)"
        elif not small_ok and any(k == "extra" and r.ok for k, _, r in traffic):
            verdict = "VPN доходит до вашего адреса, но не до интернета — у сервера нет выхода наружу или не работает его DNS"
        elif not small_ok:
            verdict = "соединение устанавливается, но данные не идут — сервер не принимает клиента или трафик режется сразу"
        elif frozen:
            verdict = f"маленькие запросы проходят, большие замирают на ~{kb(frozen[0].stalled_at)} — заморозка ТСПУ"
        elif big and not all(r.ok for r in big):
            verdict = "маленькие запросы проходят, большие обрываются — нестабильная или урезанная связь"
        else:
            speeds = [r.speed() for r in big if r.speed()]
            verdict = "РАБОТАЕТ" + (f", до {max(speeds) * 8 / 1e6:.1f} Мбит/с" if speeds else "")
        say(f"  {rep['remark']}: {verdict}")


def main():
    ap = argparse.ArgumentParser(description="Пошаговая диагностика VPN-подключения (bog netdiag)")
    ap.add_argument("subscription", nargs="?", default="", help="ссылка на подписку (JSON или обычную), ссылка vless://… или путь к файлу")
    ap.add_argument("--xray", help="путь к готовому бинарнику Xray (иначе скачается с GitHub)")
    ap.add_argument("--quick", action="store_true", help="только маленькие запросы через VPN, без больших загрузок")
    ap.add_argument("--only", help="проверять только локации, в названии которых есть этот текст")
    ap.add_argument("--report", help="куда сохранить отчёт (по умолчанию рядом со скриптом)")
    ap.add_argument("--url", action="append", default=[], help="дополнительный адрес для проверки через VPN (можно несколько)")
    args = ap.parse_args()
    EXTRA_URLS.extend(args.url)

    say(f"bog netdiag {VERSION} — диагностика подключения по шагам")
    net = network_info()
    section("Подписка")
    source = pick_subscription(args.subscription)
    content = None
    try:
        if not source:
            warn("ссылка не указана — проверяю только саму сеть, без локаций")
        elif os.path.exists(source):
            content = open(source, encoding="utf-8").read()
        elif "://" in source and source.split("://", 1)[0] in ("http", "https"):
            req = urllib.request.Request(source, headers={"User-Agent": "v2rayNG/1.9 " + UA})
            t0 = time.monotonic()
            with urllib.request.urlopen(req, timeout=20) as resp:
                content = resp.read().decode("utf-8", "replace")
            ok(f"подписка загружена за {(time.monotonic() - t0) * 1000:.0f} мс, {kb(len(content))}")
        else:
            content = source
    except Exception as e:
        bad(f"подписку не скачать: {type(e).__name__}: {e}")
        info("если сайт подписки недоступен из этой сети — это уже блокировка; скачайте подписку на другом")
        info("устройстве, сохраните в файл и передайте его скрипту вместо ссылки")
        content = None
    configs = parse_subscription(content) if content else []
    if args.only:
        configs = [c for c in configs if args.only.lower() in c[0].lower()]
    if configs:
        ok(f"локаций в подписке: {len(configs)}")
    elif source:
        bad("в подписке не найдено ни одной локации")

    ctrl = controls()
    xray = find_xray(args.xray) if configs else None
    reports = [test_location(i + 1, len(configs), remark, cfg, xray, args.quick) for i, (remark, cfg) in enumerate(configs)]
    summary(net, ctrl, reports)

    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    name = f"bog-netdiag-{stamp}.txt"
    places = [args.report] if args.report else [
        "/sdcard/Download", os.path.expanduser("~/storage/downloads"),
        os.path.dirname(os.path.abspath(__file__)), os.getcwd()]
    for place in places:
        path = place if args.report else os.path.join(place, name)
        try:
            with open(path, "w", encoding="utf-8") as f:
                f.write("\n".join(OUT) + "\n")
        except OSError:
            continue
        say(f"\nОтчёт сохранён: {path} — перешлите этот файл (ID клиентов и IP в нём скрыты)")
        break
    else:
        say("\nОтчёт сохранить не удалось; скопируйте текст выше")


def looks_like_subscription(text):
    text = (text or "").strip()
    return text.startswith(("http://", "https://", "vless://", "vmess://", "trojan://", "ss://")) and " " not in text


def pick_subscription(given):
    """The link from the command line, the SUBSCRIPTION constant, the clipboard, or typed in."""
    for candidate, origin in ((given, "из командной строки"), (SUBSCRIPTION, "из начала скрипта")):
        if candidate.strip():
            info(f"ссылка {origin}")
            return candidate.strip()
    clip = ""
    for cmd in (["termux-clipboard-get"], ["pbpaste"], ["wl-paste", "-n"], ["xclip", "-o", "-selection", "clipboard"],
                ["powershell", "-NoProfile", "-Command", "Get-Clipboard"]):
        if shutil.which(cmd[0]):
            try:
                clip = subprocess.run(cmd, capture_output=True, text=True, timeout=5).stdout.strip()
            except Exception:
                clip = ""
            if clip:
                break
    if looks_like_subscription(clip):
        info("ссылка взята из буфера обмена")
        return clip
    say("  Вставьте ссылку на подписку и нажмите Enter (просто Enter — проверить только сеть):")
    try:
        return input("  > ").strip()
    except EOFError:
        try:
            with open("/dev/tty", encoding="utf-8") as tty:
                print("  > ", end="", flush=True)
                return tty.readline().strip()
        except OSError:
            return ""


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        say("\nпрервано")
