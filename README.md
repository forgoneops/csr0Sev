<div align="center">

# CAESAR

**Manage agent conversations, tasks and approvals in one local workspace.**

Local-first, runtime-agnostic workspace for Linux, Windows, and mobile PWA.

[![License: AGPL-3.0-or-later](https://img.shields.io/badge/license-AGPL--3.0--or--later-E27A43)](LICENSE)
![Version](https://img.shields.io/badge/version-0.1.0-72AEBC)
![Runtime](https://img.shields.io/badge/runtime-Bun-1B181C)
![Native](https://img.shields.io/badge/native-Tauri%202-1B181C)

[Quick start](#quick-start) · [Features](#features) · [Screenshots](#screenshots) · [Boundaries](#boundaries) · [Development](#development) · [License](#license)

![CAESAR Operations cockpit](docs/screenshots/operations-1440.webp)

</div>

## Why CAESAR

Open Operations to review pending decisions, follow work across agents and check spending.
Switch to Chat to continue a conversation, or open Brain to inspect proposed changes to your notes.

- **Your agents, not ours.** Built-in connectors for Hermes, Claude Code, Codex, and Antigravity,
  plus custom OpenAI-compatible HTTP endpoints, CLI agents, webhooks, and MCP servers.
- **Local storage.** Notes, chats, layouts and spend logs are stored on your machine.
  Connected providers can receive messages you send them. Check the recipient before sending.
- **Operator controls.** Review pending requests in the approval inbox. Configure allowed
  destinations before using HTTP connectors. External CLI tools have their own permissions.

## Quick start

### Run in your browser (fastest)

Requires [Bun](https://bun.sh) 1.2 or newer. No `bun install` is needed just to run the app.

```bash
git clone https://github.com/forgoneops/csr0Sev.git caesar
cd caesar/core/shell-screen
PORT=4817 bun run start
```

Open <http://127.0.0.1:4817/>. (If you omit `PORT`, the server picks a free local port and prints
the URL.)

On first launch:
1. The server binds to `127.0.0.1` only.
2. The first-run setup checks your machine, detects installed agent CLIs, and lets you pick a
   primary connector or skip straight to the workspace.
3. For HTTP connectors, allow the exact host and trigger together in the egress policy. Allowing one trigger does not authorize others on the same host.

### Build the native desktop app

The native shell is a Tauri 2 window with the screen assets and compiled Bun sidecar embedded. It
requires Bun, Rust (`cargo`), and on Linux `webkit2gtk-4.1`.

From the repository root:

```bash
# On a fresh machine, fetch Rust crates once (native/build.sh builds Cargo --offline):
cargo fetch --manifest-path native/src-tauri/Cargo.toml

bun run build          # runs native/build.sh
```

Output binaries are written to `native/src-tauri/target/release/caesar-native` and
`native/src-tauri/target/release/caesar-shell-server`.

Packaging scripts live in `packaging/`:
- Linux: AppImage (`packaging/appimage/`), Debian package (`packaging/deb/`), and Arch `PKGBUILD`
  (`packaging/arch/`).
- Windows x64: `packaging/windows/build-windows.ps1` (see [packaging/windows/README.md](packaging/windows/README.md)).

## Features

### Operations cockpit
One screen for everything that needs attention: live crew status, board work (queued, running,
review, done), missions, and a *Waiting for You* lane streamed over Server-Sent Events. Tracks daily
and monthly AI spend in USD and PLN with budget alerts.

### Chat with any engine
One chat surface for every connected agent. Pick the engine per conversation, mention crew members
with `@`, run `/` commands, attach files, or use voice input. Set any connector as primary or
disable it without breaking the rest.

### Brain: shared memory you own
A local Markdown vault shared across all agents. Agents cannot silently overwrite owner notes: they
submit proposals for you to accept or reject, or work inside a timed edit grant on a single note.
Includes a memory map built from real `[[links]]`, an inbox, and optional sync to a server you own.

### Desk: optional modules
Board, Crew, Terminal, Widgets, Marketplace, Devices, Business, Missions, Desktop control, Engines,
Voice, Media, Mail and Calendar (CalDAV, RFC 5545), Skill Vault, Automations, MCP Servers, and Diff
Review. Modules are optional, sandboxed, and verified by SHA-256 before loading.

### Workspaces
Custom widget pages with versioned layouts, atomic file saves, and automatic recovery from corrupt
state files.

### Security by default
- Egress policy denies outgoing calls until you allow each exact host and trigger.
- Connector HTTP requests refuse redirects so an endpoint cannot bounce traffic elsewhere.
- Secrets go to the OS keyring (`libsecret`) first, with a mode `0600` local file only as fallback.
- Computer control is off until explicitly enabled, with an audit log on every call.

### Appearance
Two themes (Neo-Roma and Neutral), four palettes (Ember, Neon, Ice, Aurum), three motion levels
(Full, Reduced, Off), and English or Polish in one panel. Neo-Roma's background code rain follows
your palette, speeds up while agents work, and stops completely with Motion Off.

## Screenshots

<table>
<tr>
<td width="50%"><img src="docs/screenshots/appearance-1440.webp" alt="Appearance panel"><br><sub>Appearance: theme, palette, motion, language</sub></td>
<td width="50%"><img src="docs/screenshots/desk-1440.webp" alt="Desk with modules"><br><sub>Desk: optional modules</sub></td>
</tr>
<tr>
<td><img src="docs/screenshots/brain-1440.webp" alt="Brain"><br><sub>Brain: proposals, timed edit grants, memory map</sub></td>
<td><img src="docs/screenshots/workspaces-1440.webp" alt="Workspaces"><br><sub>Workspaces</sub></td>
</tr>
</table>

**Palettes**

| Neon | Ice | Aurum |
|---|---|---|
| <img src="docs/screenshots/palette-neon-1440.webp" alt="Neon palette"> | <img src="docs/screenshots/palette-ice-1440.webp" alt="Ice palette"> | <img src="docs/screenshots/palette-aurum-1440.webp" alt="Aurum palette"> |

**On a phone** (390 px)

| Operations | Appearance | Workspaces | Desk |
|---|---|---|---|
| <img src="docs/screenshots/palette-neon-390.webp" width="190" alt="Operations on a phone"> | <img src="docs/screenshots/appearance-390.webp" width="190" alt="Appearance on a phone"> | <img src="docs/screenshots/workspaces-390.webp" width="190" alt="Workspaces on a phone"> | <img src="docs/screenshots/desk-390.webp" width="190" alt="Desk on a phone"> |

Screenshots come from a fresh install with no agents connected.

## Boundaries

CAESAR is built with explicit limits so you know what it does and does not do:

- **No bundled models or hosted keys.** CAESAR is the cockpit and control plane, not a model host.
  You bring your own local runtime (Ollama, OpenAI-compatible server, CLI) or your own API keys and
  signed-in CLI agents.
- **Single-operator, loopback-only by default.** The server binds to `127.0.0.1` and checks `Host`
  and `Origin` headers. It is designed for one local operator, not multi-tenant cloud hosting.
- **Explicit network allow-listing.** Outbound HTTP calls from connectors stay blocked until you
  approve each host and trigger pair.
- **Platform support.** Native builds and packaging scripts target Linux and Windows x64. macOS
  packaging is not included in this release.
- **Early 0.1.0 release.** Usable today, moving fast. Expect rough edges and breaking changes before
  1.0. See [CHANGELOG.md](CHANGELOG.md).

## Development

See [Contributing](CONTRIBUTING.md) for safe test fixtures and review guidelines. From the repository root:

```bash
bun install --frozen-lockfile
bun run typecheck                           # TypeScript check, no emit
bun run test                                # core package tests
bun run test:all                            # core, platform, setup, modules and slice checks
bun run gates                               # release gates (run bun run build first)
sh core/shell-screen/test/browser/run.sh    # real-browser E2E (requires Chromium)
```

Release gates check for leaked consumer data, rounded corners, embedded asset parity, a binary smoke
test, and brand purity. The browser E2E suite runs 15 scenarios at desktop (1440 px) and phone
(390 px) widths.

### Repository layout

| Path | What it is |
|---|---|
| `core/shell-screen/` | Web/PWA screen (plain HTML/CSS/TypeScript) and Bun host server |
| `core/*` | Local services: workspaces, chat, connectors, brain, operations, egress, secrets, setup, updater, harness, diff-review |
| `modules/` | Optional Desk modules, sandboxed and SHA-256 verified |
| `skills/` | Built-in skill definitions |
| `themes/` | Neo-Roma and Neutral theme packs |
| `native/` | Tauri 2 native wrapper and build script |
| `packaging/` | Linux (AppImage, Debian, Arch) and Windows x64 packaging |
| `tools/` | Release gate scripts |

## License

CAESAR is free software, made by people for people, and it stays free.

- **Code:** [GNU AGPL-3.0-or-later](LICENSE). Use it, change it, and share it, for any purpose,
  forever. If you distribute a modified CAESAR, or run one as a network service, you must give your
  users its complete source under the same license. Nobody can turn CAESAR into a closed product.
- **Name and brand:** the CAESAR name, emblem, the Caesar character, and "Apps Together Strong" are
  not covered by the code license. Forks are welcome under their own name. See
  [TRADEMARKS.md](TRADEMARKS.md).
- **Artwork:** the Neo-Roma backgrounds and banners in `themes/neo-roma/art/` were generated with AI
  for CAESAR and ship with it under the same terms as the code.
