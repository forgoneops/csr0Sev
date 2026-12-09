#!/usr/bin/env bash
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT_DIR="${OUT_DIR:-$PROJECT_ROOT/packaging/dist}"
VERSION="${VERSION:-$(sed -n 's/^version = "\([^"]*\)"/\1/p' "$PROJECT_ROOT/native/src-tauri/Cargo.toml" | head -n1)}"
VERSION="${VERSION:-0.1.0}"
ARCH="${ARCH:-amd64}"

NATIVE_BIN="$PROJECT_ROOT/native/src-tauri/target/release/caesar-native"
SIDECAR_BIN="$PROJECT_ROOT/native/.generated/caesar-shell-server"
DESKTOP_FILE="$PROJECT_ROOT/packaging/caesar.desktop"
ICON_FILE="$PROJECT_ROOT/packaging/caesar.svg"

if [[ ! -x "$NATIVE_BIN" || ! -x "$SIDECAR_BIN" ]]; then
  echo "Building native binaries via native/build.sh..."
  bash "$PROJECT_ROOT/native/build.sh"
fi

command -v dpkg-deb >/dev/null 2>&1 || {
  echo "dpkg-deb is required to build the .deb package." >&2
  exit 1
}

STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGE_DIR"' EXIT

PKG_ROOT="$STAGE_DIR/caesar_${VERSION}_${ARCH}"
install -d -m 755 \
  "$PKG_ROOT/DEBIAN" \
  "$PKG_ROOT/usr/bin" \
  "$PKG_ROOT/usr/share/applications" \
  "$PKG_ROOT/usr/share/icons/hicolor/scalable/apps" \
  "$PKG_ROOT/usr/share/doc/caesar"

install -m 755 "$NATIVE_BIN" "$PKG_ROOT/usr/bin/caesar-native"
install -m 755 "$SIDECAR_BIN" "$PKG_ROOT/usr/bin/caesar-shell-server"
install -m 644 "$DESKTOP_FILE" "$PKG_ROOT/usr/share/applications/caesar.desktop"
install -m 644 "$ICON_FILE" "$PKG_ROOT/usr/share/icons/hicolor/scalable/apps/caesar.svg"
if [[ -f "$PROJECT_ROOT/LICENSE" ]]; then
  install -m 644 "$PROJECT_ROOT/LICENSE" "$PKG_ROOT/usr/share/doc/caesar/copyright"
fi

cat > "$PKG_ROOT/DEBIAN/control" <<EOF
Package: caesar
Version: ${VERSION}
Section: devel
Priority: optional
Architecture: ${ARCH}
Maintainer: CAESAR Project <noreply@caesar.local>
Depends: libwebkit2gtk-4.1-0 | libwebkit2gtk-4.0-37, libgtk-3-0
Description: Local-first AI workspace, agent crew, and personal brain
 CAESAR is a local-first desktop workspace with pluggable AI agents,
 approval gates, and a unified local brain.
EOF

mkdir -p "$OUT_DIR"
DEB_PATH="$OUT_DIR/caesar_${VERSION}_${ARCH}.deb"
dpkg-deb --build --root-owner-group "$PKG_ROOT" "$DEB_PATH"
echo "Built Debian package: $DEB_PATH"
