#!/usr/bin/env bash
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT_DIR="${OUT_DIR:-$PROJECT_ROOT/packaging/dist}"
VERSION="${VERSION:-$(sed -n 's/^version = "\([^"]*\)"/\1/p' "$PROJECT_ROOT/native/src-tauri/Cargo.toml" | head -n1)}"
VERSION="${VERSION:-0.1.0}"
ARCH="${ARCH:-x86_64}"

NATIVE_BIN="$PROJECT_ROOT/native/src-tauri/target/release/caesar-native"
SIDECAR_BIN="$PROJECT_ROOT/native/.generated/caesar-shell-server"
DESKTOP_FILE="$PROJECT_ROOT/packaging/caesar.desktop"
ICON_FILE="$PROJECT_ROOT/packaging/caesar.svg"

if [[ ! -x "$NATIVE_BIN" || ! -x "$SIDECAR_BIN" ]]; then
  echo "Building native binaries via native/build.sh..."
  bash "$PROJECT_ROOT/native/build.sh"
fi

APPDIR="$OUT_DIR/CAESAR.AppDir"
rm -rf "$APPDIR"
install -d -m 755 \
  "$APPDIR/usr/bin" \
  "$APPDIR/usr/share/applications" \
  "$APPDIR/usr/share/icons/hicolor/scalable/apps"

install -m 755 "$NATIVE_BIN" "$APPDIR/usr/bin/caesar-native"
install -m 755 "$SIDECAR_BIN" "$APPDIR/usr/bin/caesar-shell-server"
install -m 644 "$DESKTOP_FILE" "$APPDIR/caesar.desktop"
install -m 644 "$DESKTOP_FILE" "$APPDIR/usr/share/applications/caesar.desktop"
install -m 644 "$ICON_FILE" "$APPDIR/caesar.svg"
install -m 644 "$ICON_FILE" "$APPDIR/usr/share/icons/hicolor/scalable/apps/caesar.svg"

cat > "$APPDIR/AppRun" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
HERE="$(dirname "$(readlink -f "${0}")")"
export PATH="${HERE}/usr/bin:${PATH:-}"
exec "${HERE}/usr/bin/caesar-native" "$@"
EOF
chmod 755 "$APPDIR/AppRun"

if command -v appimagetool >/dev/null 2>&1; then
  APPIMAGE_PATH="$OUT_DIR/CAESAR-${VERSION}-${ARCH}.AppImage"
  ARCH="$ARCH" appimagetool "$APPDIR" "$APPIMAGE_PATH"
  echo "Built AppImage: $APPIMAGE_PATH"
else
  echo "appimagetool not found; prepared AppDir at: $APPDIR"
fi
