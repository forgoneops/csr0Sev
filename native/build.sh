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
PROJECT_ROOT="$PROJECT_ROOT" GENERATED_DIR="$GENERATED" bun -e '
  const fs = require("node:fs");
  const path = require("node:path");
  const root = process.env.PROJECT_ROOT;
  const output = process.env.GENERATED_DIR;
  const screen = path.join(root, "core/shell-screen");
  const assets = {};
  for (const [url, file] of Object.entries({
    "/": "index.html", "/index.html": "index.html",
    "/manifest.webmanifest": "manifest.webmanifest", "/sw.js": "sw.js",
    "/src/client.js": "src/client.ts", "/src/chat-ui.js": "src/chat-ui.ts",
    "/src/tabularium.js": "src/tabularium.ts", "/src/tabularium.css": "src/tabularium.css",
    "/src/updater-ui.js": "src/updater-ui.ts", "/src/updater.css": "src/updater.css",
    "/src/slice6-ui.js": "src/slice6-ui.ts", "/src/slice6.css": "src/slice6.css",
    "/src/theme-ui.js": "src/theme-ui.ts",
    "/src/command-palette.js": "src/command-palette.ts",
    "/src/operator-ui.js": "src/operator-ui.ts",
    "/src/operations-ui.js": "src/operations-ui.ts",
    "/src/chibi-caesar.js": "src/chibi-caesar.ts",
    "/src/mobile-pwa.js": "src/mobile-pwa.ts",
    "/themes/neo-roma/theme.css": "../../themes/neo-roma/theme.css",
    "/themes/neutral/theme.css": "../../themes/neutral/theme.css",
    ...Object.fromEntries(["archive","command","forge","system","warroom"].map(name => [`/themes/neo-roma/art/banner-${name}.webp`, `../../themes/neo-roma/art/banner-${name}.webp`])),
    "/themes/neo-roma/art/bg-a.webp": "../../themes/neo-roma/art/bg-a.webp",
    "/themes/neo-roma/art/bg-b.webp": "../../themes/neo-roma/art/bg-b.webp",
    "/src/style.css": "src/style.css",
    "/src/registry.json": "src/registry.json",
    "/src/core.js": "core.js",
    ...Object.fromEntries(["workspace","add","close","delete","desktop","done","earlier","edit","error","later","more","move","phone","rename","reset","resize","retry","search","suggestion","tablet","warning","caesar-emblem"].map(name => [`/icons/${name}.svg`, `icons/${name}.svg`]))
  })) {
    const filename = file === "core.js" ? path.join(output, file) : path.join(screen, file);
    if (file.endsWith(".webp")) {
      assets[url] = "base64:" + fs.readFileSync(filename).toString("base64");
    } else {
      const source = fs.readFileSync(filename, "utf8");
      assets[url] = file.endsWith(".ts")
        ? new Bun.Transpiler({ loader: "ts" }).transformSync(source)
        : source;
    }
  }
  fs.writeFileSync(path.join(output, "embedded-assets.ts"), `export const EMBEDDED_FILES: Readonly<Record<string, string>> = ${JSON.stringify(assets)};\n`);
'

bun build --compile "$TAURI_ROOT/sidecar.ts" --outfile "$GENERATED/caesar-shell-server"
RUSTFLAGS="${RUSTFLAGS:-} --remap-path-prefix=$HOME=/build --remap-path-prefix=$PROJECT_ROOT=/src" cargo build --release --offline --manifest-path "$TAURI_ROOT/Cargo.toml"
cp "$GENERATED/caesar-shell-server" "$TAURI_ROOT/target/release/caesar-shell-server"
echo "Built Caesar in $TAURI_ROOT/target/release/caesar-native"
