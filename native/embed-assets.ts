// Builds native/.generated/embedded-assets.ts: every file the shell screen serves, inlined so the
// compiled caesar-shell-server needs no files on disk. Single source of truth for Linux
// (native/build.sh) and Windows (packaging/windows/build-windows.ps1); Gate C checks this map.
//   bun native/embed-assets.ts <project root> <generated dir>

const fs = require("node:fs");
const path = require("node:path");
const root = process.argv[2] ?? process.env.PROJECT_ROOT;
const output = process.argv[3] ?? process.env.GENERATED_DIR;
if (!root || !output) throw new Error("usage: bun native/embed-assets.ts <project root> <generated dir>");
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
  "/src/caesar-widgets.js": "src/caesar-widgets.ts",
  "/src/chibi-caesar.js": "src/chibi-caesar.ts",
  "/src/mobile-pwa.js": "src/mobile-pwa.ts",
  "/themes/neo-roma/theme.css": "../../themes/neo-roma/theme.css",
  "/themes/neutral/theme.css": "../../themes/neutral/theme.css",
  ...Object.fromEntries(["archive","command","forge","system","warroom"].map(name => [`/themes/neo-roma/art/banner-${name}.webp`, `../../themes/neo-roma/art/banner-${name}.webp`])),
  "/themes/neo-roma/art/bg-a.webp": "../../themes/neo-roma/art/bg-a.webp",
  "/themes/neo-roma/art/bg-b.webp": "../../themes/neo-roma/art/bg-b.webp",
  "/themes/neo-roma/art/chibi-caesar.webp": "../../themes/neo-roma/art/chibi-caesar.webp",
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
