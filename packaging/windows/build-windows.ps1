[CmdletBinding()]
param(
    [string]$OutDir = "",
    [string]$Version = "",
    [switch]$Zip
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$NativeRoot = Join-Path $ProjectRoot "native"
$TauriRoot = Join-Path $NativeRoot "src-tauri"
$Generated = Join-Path $NativeRoot ".generated"

if (-not $Version) {
    $CargoToml = Join-Path $TauriRoot "Cargo.toml"
    if (Test-Path $CargoToml) {
        $match = Select-String -Path $CargoToml -Pattern '^version\s*=\s*"([^"]+)"' | Select-Object -First 1
        if ($match) {
            $Version = $match.Matches[0].Groups[1].Value
        }
    }
    if (-not $Version) {
        $Version = "0.1.0"
    }
}

if (-not $OutDir) {
    $OutDir = Join-Path $ProjectRoot "dist\windows\caesar"
}

foreach ($tool in @("bun", "cargo")) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
        throw "Required tool '$tool' was not found on PATH."
    }
}

New-Item -ItemType Directory -Force -Path $Generated | Out-Null

Write-Host "Generating icons and embedded shell assets..."
& bun (Join-Path $NativeRoot "create-icon.mjs")
if ($LASTEXITCODE -ne 0) { throw "create-icon.mjs failed with exit code $LASTEXITCODE" }

& bun build (Join-Path $ProjectRoot "core\workspaces\src\index.ts") `
    --target browser `
    --outfile (Join-Path $Generated "core.js")
if ($LASTEXITCODE -ne 0) { throw "bun build core.js failed with exit code $LASTEXITCODE" }

$embedScript = @'
const fs = require("node:fs");
const path = require("node:path");
const root = process.env.PROJECT_ROOT;
const output = process.env.GENERATED_DIR;
const screen = path.join(root, "core", "shell-screen");
const icons = [
  "workspace","add","close","delete","desktop","done","earlier","edit","error",
  "later","more","move","phone","rename","reset","resize","retry","search",
  "suggestion","tablet","warning"
];
const map = {
  "/": "index.html",
  "/index.html": "index.html",
  "/manifest.webmanifest": "manifest.webmanifest",
  "/sw.js": "sw.js",
  "/src/client.js": "src/client.ts",
  "/src/chat-ui.js": "src/chat-ui.ts",
  "/src/tabularium.js": "src/tabularium.ts",
  "/src/tabularium.css": "src/tabularium.css",
  "/src/updater-ui.js": "src/updater-ui.ts",
  "/src/updater.css": "src/updater.css",
  "/src/slice6-ui.js": "src/slice6-ui.ts",
  "/src/slice6.css": "src/slice6.css",
  "/src/theme-ui.js": "src/theme-ui.ts",
  "/themes/neo-roma/theme.css": "../../themes/neo-roma/theme.css",
  "/themes/neutral/theme.css": "../../themes/neutral/theme.css",
  "/src/style.css": "src/style.css",
  "/src/registry.json": "src/registry.json",
  "/src/core.js": "core.js",
  ...Object.fromEntries(icons.map((name) => [`/icons/${name}.svg`, `icons/${name}.svg`]))
};
const assets = {};
for (const [url, file] of Object.entries(map)) {
  const filename = file === "core.js" ? path.join(output, file) : path.join(screen, file);
  const source = fs.readFileSync(filename, "utf8");
  assets[url] = file.endsWith(".ts")
    ? new Bun.Transpiler({ loader: "ts" }).transformSync(source)
    : source;
}
fs.writeFileSync(
  path.join(output, "embedded-assets.ts"),
  `export const EMBEDDED_FILES: Readonly<Record<string, string>> = ${JSON.stringify(assets)};\n`
);
'@

$prevProjectRoot = $env:PROJECT_ROOT
$prevGeneratedDir = $env:GENERATED_DIR
try {
    $env:PROJECT_ROOT = $ProjectRoot
    $env:GENERATED_DIR = $Generated
    & bun -e $embedScript
    if ($LASTEXITCODE -ne 0) { throw "Embedded asset generation failed with exit code $LASTEXITCODE" }
} finally {
    $env:PROJECT_ROOT = $prevProjectRoot
    $env:GENERATED_DIR = $prevGeneratedDir
}

Write-Host "Compiling caesar-shell-server.exe..."
$SidecarExe = Join-Path $Generated "caesar-shell-server.exe"
& bun build --compile (Join-Path $TauriRoot "sidecar.ts") --outfile $SidecarExe
if ($LASTEXITCODE -ne 0) { throw "bun build --compile failed with exit code $LASTEXITCODE" }

Write-Host "Building caesar-native.exe (release, offline)..."
$prevRustFlags = $env:RUSTFLAGS
$remapFlags = "--remap-path-prefix=$env:USERPROFILE=/build --remap-path-prefix=$ProjectRoot=/src"
try {
    if ($prevRustFlags) {
        $env:RUSTFLAGS = "$prevRustFlags $remapFlags"
    } else {
        $env:RUSTFLAGS = $remapFlags
    }
    & cargo build --release --offline --manifest-path (Join-Path $TauriRoot "Cargo.toml")
    if ($LASTEXITCODE -ne 0) { throw "cargo build failed with exit code $LASTEXITCODE" }
} finally {
    $env:RUSTFLAGS = $prevRustFlags
}

$NativeExe = Join-Path $TauriRoot "target\release\caesar-native.exe"
if (-not (Test-Path $NativeExe)) {
    throw "Expected native binary not found at $NativeExe"
}

Write-Host "Staging Windows bundle in $OutDir..."
if (Test-Path $OutDir) {
    Remove-Item -Recurse -Force $OutDir
}
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

Copy-Item -Path $NativeExe -Destination (Join-Path $OutDir "caesar-native.exe")
Copy-Item -Path $SidecarExe -Destination (Join-Path $OutDir "caesar-shell-server.exe")

$IconFile = Join-Path $ProjectRoot "packaging\caesar.svg"
if (Test-Path $IconFile) {
    Copy-Item -Path $IconFile -Destination (Join-Path $OutDir "caesar.svg")
}

$LicenseFile = Join-Path $ProjectRoot "LICENSE"
if (Test-Path $LicenseFile) {
    Copy-Item -Path $LicenseFile -Destination (Join-Path $OutDir "LICENSE.txt")
}

$BuildInfo = @{
    name      = "CAESAR"
    version   = $Version
    arch      = "x64"
    platform  = "windows"
    binaries  = @("caesar-native.exe", "caesar-shell-server.exe")
    builtAt   = (Get-Date).ToUniversalTime().ToString("o")
} | ConvertTo-Json -Depth 3
Set-Content -Path (Join-Path $OutDir "bundle-manifest.json") -Value $BuildInfo -Encoding UTF8

Write-Host "Staged CAESAR $Version Windows bundle: $OutDir"

if ($Zip) {
    $ParentDir = Split-Path -Parent $OutDir
    $ZipPath = Join-Path $ParentDir "CAESAR-$Version-windows-x64.zip"
    if (Test-Path $ZipPath) {
        Remove-Item -Force $ZipPath
    }
    Compress-Archive -Path (Join-Path $OutDir "*") -DestinationPath $ZipPath -CompressionLevel Optimal
    Write-Host "Created portable archive: $ZipPath"
}
