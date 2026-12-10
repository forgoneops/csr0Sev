#!/usr/bin/env bash
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NATIVE_ROOT="$PROJECT_ROOT/native"
TAURI_ROOT="$NATIVE_ROOT/src-tauri"
GENERATED="$NATIVE_ROOT/.generated"

command -v bun >/dev/null || { echo "Bun is required to build the embedded screen." >&2; exit 1; }
command -v cargo >/dev/null || { echo "Cargo is required to build the native app." >&2; exit 1; }
mkdir -p "$GENERATED"
bun "$NATIVE_ROOT/create-icon.mjs"

bun build "$PROJECT_ROOT/core/workspaces/src/index.ts" --target browser --outfile "$GENERATED/core.js"
bun "$NATIVE_ROOT/embed-assets.ts" "$PROJECT_ROOT" "$GENERATED"

bun build --compile "$TAURI_ROOT/sidecar.ts" --outfile "$GENERATED/caesar-shell-server"
RUSTFLAGS="${RUSTFLAGS:-} --remap-path-prefix=$HOME=/build --remap-path-prefix=$PROJECT_ROOT=/src" cargo build --release --offline --manifest-path "$TAURI_ROOT/Cargo.toml"
cp "$GENERATED/caesar-shell-server" "$TAURI_ROOT/target/release/caesar-shell-server"
echo "Built Caesar in $TAURI_ROOT/target/release/caesar-native"
