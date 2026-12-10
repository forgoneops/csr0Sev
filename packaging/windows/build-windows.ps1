[CmdletBinding()]
param(
    [string]$OutDir = "",
    [string]$Version = "",
    [switch]$Zip,
    # Use only crates already in the local cargo cache (matches native/build.sh). Off by default so a
    # fresh machine or CI runner can fetch dependencies.
    [switch]$Offline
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

# Same asset map as native/build.sh (native/embed-assets.ts is the single source; Gate C checks it).
& bun (Join-Path $NativeRoot "embed-assets.ts") $ProjectRoot $Generated
if ($LASTEXITCODE -ne 0) { throw "Embedded asset generation failed with exit code $LASTEXITCODE" }

Write-Host "Compiling caesar-shell-server.exe..."
$SidecarExe = Join-Path $Generated "caesar-shell-server.exe"
& bun build --compile (Join-Path $TauriRoot "sidecar.ts") --outfile $SidecarExe
if ($LASTEXITCODE -ne 0) { throw "bun build --compile failed with exit code $LASTEXITCODE" }

Write-Host "Building caesar-native.exe (release)..."
$prevRustFlags = $env:RUSTFLAGS
$remapFlags = "--remap-path-prefix=$env:USERPROFILE=/build --remap-path-prefix=$ProjectRoot=/src"
try {
    if ($prevRustFlags) {
        $env:RUSTFLAGS = "$prevRustFlags $remapFlags"
    } else {
        $env:RUSTFLAGS = $remapFlags
    }
    $cargoArgs = @("build", "--release", "--manifest-path", (Join-Path $TauriRoot "Cargo.toml"))
    if ($Offline) { $cargoArgs += "--offline" }
    & cargo @cargoArgs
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
