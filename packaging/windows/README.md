# CAESAR Windows Packaging

Build and package CAESAR as a native Windows x64 application using Tauri 2 (WebView2) and a compiled Bun sidecar.

## Prerequisites

- Windows 10 (1903+) or Windows 11 x64
- Microsoft Edge WebView2 Runtime (preinstalled on Windows 11; Evergreen bootstrapper bundled for Windows 10)
- Rust toolchain (`msvc` target) with vendored/cached crates for `--offline` builds
- Visual Studio C++ Build Tools (Desktop development with C++)
- Bun (`bun` on `PATH`)
- Optional installer toolchains: NSIS (`makensis`) or WiX Toolset v3/v4 (`wix`)

## Build & Stage Bundle

Run from the repository root in PowerShell 7 (`pwsh`):

```powershell
pwsh -File packaging/windows/build-windows.ps1
```

To also produce a portable ZIP archive:

```powershell
pwsh -File packaging/windows/build-windows.ps1 -Zip
```

What the script does:
1. Generates icons and bundles the shell UI assets into `native/.generated/embedded-assets.ts`.
2. Compiles `caesar-shell-server.exe` via `bun build --compile` with embedded assets.
3. Compiles `caesar-native.exe` via `cargo build --release --offline` with `--remap-path-prefix` so local paths are stripped from release symbols.
4. Stages a clean `dist/windows/caesar/` directory containing `caesar-native.exe`, `caesar-shell-server.exe`, `caesar.svg`, `LICENSE.txt` (when present), and `bundle-manifest.json`.

## NSIS / MSI Installers (Tauri 2 WebView2)

The staged `dist/windows/caesar/` directory can be wrapped directly with NSIS (`.exe`), WiX (`.msi`), or built through Tauri 2's Windows bundler:

- **NSIS (`.exe`)**: per-user or per-machine installer with WebView2 Evergreen check.
- **WiX (`.msi`)**: enterprise-ready MSI package for Group Policy / Intune deployment.
- **Portable ZIP**: pass `-Zip` to `build-windows.ps1` to emit `dist/windows/CAESAR-<version>-windows-x64.zip`.

## Native Windows Integrations

### Windows Credential Manager

CAESAR stores API keys and connector tokens in Windows Credential Manager (backed by DPAPI) rather than plaintext config files. Secret reads and writes stay local to the signed-in Windows user profile.

### UI Automation (UIA) CUA Bridge

Native Computer Use on Windows attaches to the `windows-uia` platform driver (`ComputerUseController` in `modules/caesar-desktop/src/cua.ts`):

- **Opt-in only**: disabled by default until explicitly enabled; supports an immediate emergency kill-switch (`aborted` state).
- **Snapshot-bound actions**: every click, key, menu, or type action must reference the latest UIA accessibility snapshot and element token.
- **Sensitive-window blocklist**: automatically blocks snapshots and actions on password managers and elevation prompts, including Windows Credential Manager and User Account Control (`UAC`).
- **Audited & redacted**: every action is recorded in the local audit log, with typed text redacted for password fields.
