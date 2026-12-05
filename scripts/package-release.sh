#!/usr/bin/env bash
# Builds x-ui-linux-<arch>.tar.gz from this checkout, in the layout install.sh expects,
# for `XUI_ARCHIVE=<path> bash install.sh`. Run on the target OS (CGo SQLite needs gcc).
# XUI_STATIC=1 links fully static against musl (Alpine) so the binary runs on any distro;
# XUI_BUILD_COMMIT marks a dev-channel build (config.IsDevBuild).
set -euo pipefail

die() {
    echo "package-release: $*" >&2
    exit 1
}

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
case $(uname -m) in
    x86_64 | amd64) arch=amd64 ;;
    aarch64 | arm64) arch=arm64 ;;
    *) die "unsupported architecture $(uname -m)" ;;
esac
out=${1:-"$root/x-ui-linux-${arch}.tar.gz"}
[[ "$out" == /* ]] || out="$PWD/$out"

for tool in go gcc curl unzip tar sha256sum; do
    command -v "$tool" > /dev/null || die "$tool is required"
done
[[ -s "$root/internal/web/dist/index.html" ]] || die 'frontend bundle missing: run "cd frontend && npm run build" first'

work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$work/x-ui"

ldflags='-w -s'
if [[ -n "${XUI_BUILD_COMMIT:-}" ]]; then
    ldflags+=" -X github.com/mhsanaei/3x-ui/v3/internal/config.buildCommit=${XUI_BUILD_COMMIT}"
    ldflags+=" -X github.com/mhsanaei/3x-ui/v3/internal/config.buildDate=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
fi
if [[ "${XUI_STATIC:-}" == 1 ]]; then
    [[ "$(ldd --version 2>&1 || true)" == *musl* ]] || die 'XUI_STATIC=1 needs a musl toolchain (Alpine)'
    ldflags+=" -linkmode external -extldflags -static"
    export CGO_CFLAGS="${CGO_CFLAGS:-} -D_LARGEFILE64_SOURCE"
fi

echo "==> Building panel binary ($arch)"
(cd "$root" && CGO_ENABLED=1 go build -trimpath -ldflags "$ldflags" -o "$work/x-ui/x-ui" .)

echo '==> Fetching Xray, mtg-multi and geo files'
(cd "$work" && sh "$root/DockerInit.sh" "$arch")
mv "$work/build/bin" "$work/x-ui/bin"

for file in x-ui.sh x-ui.rc x-ui.service.debian x-ui.service.rhel x-ui.service.arch; do
    install -m 0644 "$root/$file" "$work/x-ui/$file"
done
chmod 0755 "$work/x-ui/x-ui" "$work/x-ui/x-ui.sh"

tar -C "$work" -czf "$out" x-ui
(cd "$(dirname "$out")" && sha256sum "$(basename "$out")" > "$(basename "$out").sha256")
echo "==> $out"
