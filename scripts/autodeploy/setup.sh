#!/usr/bin/env bash
# One-time server setup for auto-deploy: git, Go and Node build toolchains, a read-only GitHub
# deploy key, and a systemd timer that runs bog-autodeploy every minute.
# Usage: sudo bash scripts/autodeploy/setup.sh [health-url]
set -Eeuo pipefail

[[ $EUID -eq 0 ]] || { echo "run as root" >&2; exit 1; }
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
root=$(cd -- "$here/../.." && pwd)
STATE=/var/lib/bog-autodeploy
BUILD=/root/.cache/xui-build
health_url=${1:-}

case $(uname -m) in
    x86_64 | amd64) goarch=amd64 nodearch=x64 ;;
    aarch64 | arm64) goarch=arm64 nodearch=arm64 ;;
    *) echo "unsupported architecture $(uname -m)" >&2; exit 1 ;;
esac

if command -v apt-get > /dev/null; then
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq git gcc curl unzip tar xz-utils openssh-client > /dev/null
fi
mkdir -p "$BUILD" "$STATE"

go_want=$(awk '/^go /{print $2}' "$root/go.mod")
if [[ $("$BUILD/go/bin/go" env GOVERSION 2> /dev/null) != "go$go_want" ]]; then
    echo "==> Installing Go $go_want"
    file="go$go_want.linux-$goarch.tar.gz"
    curl -fsSL "https://dl.google.com/go/$file" -o "/tmp/$file"
    echo "$(curl -fsSL "https://dl.google.com/go/$file.sha256")  /tmp/$file" | sha256sum -c --quiet
    rm -rf "$BUILD/go" && tar -C "$BUILD" -xzf "/tmp/$file" && rm -f "/tmp/$file"
fi

node_major=$(tr -dc '0-9' < "$root/.nvmrc")
if [[ $("$BUILD/node/bin/node" -v 2> /dev/null | cut -d. -f1) != "v$node_major" ]]; then
    echo "==> Installing Node $node_major"
    base="https://nodejs.org/dist/latest-v$node_major.x"
    sums=$(curl -fsSL "$base/SHASUMS256.txt")
    file=$(awk -v a="linux-$nodearch.tar.xz" '$2 ~ a"$" {print $2}' <<< "$sums")
    curl -fsSL "$base/$file" -o "/tmp/$file"
    (cd /tmp && grep " $file\$" <<< "$sums" | sha256sum -c --quiet)
    rm -rf "$BUILD/node" && mkdir -p "$BUILD/node" && tar -C "$BUILD/node" --strip-components=1 -xJf "/tmp/$file"
    rm -f "/tmp/$file"
fi

if [[ ! -f $STATE/deploy_key ]]; then
    ssh-keygen -q -t ed25519 -N '' -C "bog-autodeploy@$(hostname)" -f "$STATE/deploy_key"
fi
chmod 600 "$STATE/deploy_key"

install -m 755 "$here/bog-autodeploy.sh" /usr/local/sbin/bog-autodeploy
if [[ -n $health_url || ! -f /etc/default/bog-autodeploy ]]; then
    printf 'BOG_BRANCH=main\nBOG_HEALTH_URL=%s\n' "$health_url" > /etc/default/bog-autodeploy
fi

cat > /etc/systemd/system/bog-autodeploy.service << 'EOF'
[Unit]
Description=Deploy the newest bog panel commit from GitHub
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
EnvironmentFile=-/etc/default/bog-autodeploy
ExecStart=/usr/local/sbin/bog-autodeploy
TimeoutStartSec=40min
Nice=10
EOF

cat > /etc/systemd/system/bog-autodeploy.timer << 'EOF'
[Unit]
Description=Check GitHub for new bog panel commits every minute

[Timer]
OnBootSec=2min
OnUnitInactiveSec=60s
Unit=bog-autodeploy.service

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now bog-autodeploy.timer > /dev/null

echo
echo "Add this key in GitHub: repo Settings -> Deploy keys -> Add deploy key (leave write access off):"
echo
cat "$STATE/deploy_key.pub"
echo
echo "Logs: journalctl -u bog-autodeploy -f    Deploy now: systemctl start bog-autodeploy"
