#!/usr/bin/env bash
# Deploys the newest commit of the tracked branch: build, install, health check, and a rollback
# to the previous build (and database) when the panel does not come up. Run by bog-autodeploy.timer.
set -Eeuo pipefail

BRANCH=${BOG_BRANCH:-main}
REPO_URL=${BOG_REPO_URL:-git@github.com:postalie/bog-ui.git}
STATE=${BOG_STATE_DIR:-/var/lib/bog-autodeploy}
BUILD=${BOG_BUILD_DIR:-/root/.cache/xui-build}
KEEP_BACKUPS=${BOG_KEEP_BACKUPS:-5}
HEALTH_URL=${BOG_HEALTH_URL:-}
DB=/etc/x-ui/x-ui.db
SRC=$STATE/src
FORCE=0
[[ ${1:-} == --force ]] && FORCE=1

export PATH="$BUILD/node/bin:$BUILD/go/bin:$PATH"
export GOTOOLCHAIN=local GOPATH="$BUILD/gopath" GOCACHE="$BUILD/gocache"
export GIT_SSH_COMMAND="ssh -i $STATE/deploy_key -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new"

log() { echo "[bog-autodeploy] $*"; }

mkdir -p "$STATE"
exec 9> "$STATE/lock"
flock -n 9 || exit 0

if [[ ! -d $SRC/.git ]]; then
    git clone --quiet --branch "$BRANCH" "$REPO_URL" "$SRC"
fi
git -C "$SRC" fetch --quiet origin "$BRANCH"
target=$(git -C "$SRC" rev-parse "origin/$BRANCH")
deployed=$(cat "$STATE/deployed" 2> /dev/null || true)
failed=$(cat "$STATE/failed" 2> /dev/null || true)
if ((!FORCE)) && [[ $target == "$deployed" || $target == "$failed" ]]; then
    exit 0
fi
short=${target:0:7}
log "deploying $short ($(git -C "$SRC" log -1 --format=%s "$target")), was ${deployed:0:7}"

git -C "$SRC" reset --quiet --hard "$target"
git -C "$SRC" clean --quiet -fd

build() {
    (cd "$SRC/frontend" && npm ci --no-audit --no-fund --loglevel=error && npm run build --silent)
    bash "$SRC/scripts/package-release.sh" "$STATE/x-ui-new.tar.gz"
}
if ! build > "$STATE/build.log" 2>&1; then
    tail -40 "$STATE/build.log"
    echo "$target" > "$STATE/failed"
    log "build of $short failed; the running panel is untouched"
    exit 1
fi

# install.sh prints the panel credentials, so its output never reaches the journal.
install_archive() {
    XUI_ARCHIVE=$1 XUI_NONINTERACTIVE=1 XUI_SSL_MODE=none bash "$SRC/install.sh" < /dev/null > "$STATE/install.log" 2>&1
    local status=$?
    shred -u "$STATE/install.log" 2> /dev/null || rm -f "$STATE/install.log"
    return $status
}

healthy() {
    sleep 8
    systemctl is-active --quiet x-ui || return 1
    local restarts
    restarts=$(systemctl show -p NRestarts --value x-ui)
    sleep 6
    systemctl is-active --quiet x-ui || return 1
    [[ $(systemctl show -p NRestarts --value x-ui) == "$restarts" ]] || return 1
    if [[ -n $HEALTH_URL ]]; then
        local code
        code=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 10 "$HEALTH_URL" || true)
        [[ $code =~ ^(200|301|302|307|308)$ ]] || return 1
    fi
}

backup="$STATE/x-ui.db.before-$short"
cp -a "$DB" "$backup"
ls -1t "$STATE"/x-ui.db.before-* 2> /dev/null | tail -n +"$((KEEP_BACKUPS + 1))" | xargs -r rm -f

if install_archive "$STATE/x-ui-new.tar.gz" && healthy; then
    mv -f "$STATE/x-ui-new.tar.gz" "$STATE/x-ui-current.tar.gz"
    echo "$target" > "$STATE/deployed"
    rm -f "$STATE/failed"
    log "deployed $short"
    exit 0
fi

echo "$target" > "$STATE/failed"
log "$short did not come up; rolling back"
journalctl -u x-ui -n 30 --no-pager || true
if [[ -f $STATE/x-ui-current.tar.gz ]]; then
    # Migrations of the failed build may have changed the schema, so the database goes back too.
    systemctl stop x-ui || true
    cp -a "$backup" "$DB"
    rm -f "$DB-wal" "$DB-shm"
    if install_archive "$STATE/x-ui-current.tar.gz" && healthy; then
        log "rolled back to ${deployed:0:7}"
    else
        log "ROLLBACK FAILED: check 'systemctl status x-ui'"
    fi
fi
exit 1
