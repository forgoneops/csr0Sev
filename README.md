<div align="center">

# CAESAR

**One operator cockpit for every AI agent you run.**

Local-first. Runtime-agnostic. Native on Linux and Windows, installable as a PWA on your phone.

[![License: AGPL-3.0-or-later](https://img.shields.io/badge/license-AGPL--3.0--or--later-E27A43)](LICENSE)
![Version](https://img.shields.io/badge/version-0.1.0-72AEBC)
![Runtime](https://img.shields.io/badge/runtime-Bun-1B181C)
![Native](https://img.shields.io/badge/native-Tauri%202-1B181C)

![CAESAR Operations cockpit](docs/screenshots/operations-1440.webp)

</div>

## Why CAESAR

Every AI lab ships its own desktop app, and each one locks you to its own model. CAESAR is the
opposite: one workspace where Claude Code, Codex, Hermes, a local model or your own script work side
by side, share one memory you own, and never act outside your machine without your approval.

- **Your agents, not ours.** Built-in connectors for Hermes, Claude Code, Codex and Antigravity, plus
  any OpenAI-compatible HTTP endpoint, any command-line agent, any webhook and any MCP server.
- **Your data stays yours.** Notes, chats, plans and settings live in local files. No account, no
  telemetry.
- **You stay in charge.** Outgoing network calls are denied by default. Anything irreversible waits
  for your yes.

## Features

### Operations cockpit
Everything that needs you, in one screen: the crew and what each agent is doing right now, the board
of queued, running and finished work, missions, and a *Waiting for You* lane. Live over Server-Sent
Events. AI spend per day and month, in USD and PLN, with a monthly budget and alerts.

### Chat with any engine
One chat surface for every connected agent. Pick the engine per conversation, mention crew members
with `@`, run commands with `/`, attach files, or talk with voice input. Set any connector as primary
or switch it off without breaking the rest.

### Brain: one memory for every agent
A local Markdown vault shared by all agents. Agents cannot silently rewrite your notes: they submit
proposals you approve or reject, or you grant a single note for a limited time. Memory map from real
`[[links]]`, inbox, and optional sync to a server you own.

### Desk: modules you switch on
Board, Crew, Terminal, Widgets, Marketplace, Devices, Business, Missions, Desktop control, Engines,
Voice, Media, Mail and Calendar (CalDAV, RFC 5545), Skill Vault, Automations, MCP Servers and Diff
Review. Each module is optional, sandboxed, and verified by SHA-256 before it loads.

### Workspaces
Pages of widgets you arrange yourself. Layouts are versioned, saved atomically, and recover from a
corrupt file instead of losing it.

### Security by default
- Egress policy denies outgoing calls until you allow a target.
- Connector HTTP calls refuse redirects, so an endpoint cannot bounce a request somewhere else.
- Credentials go to the OS keyring (libsecret) first, with a local file only as a fallback.
- Computer control is off until you enable it, and every call lands in an audit log.

### Appearance
Two themes (Neo-Roma and Neutral), four palettes (Ember, Neon, Ice, Aurum), three motion levels and
English or Polish, all in one panel. Neo-Roma's animated code rain in the background glows in your
palette and speeds up while agents work. Motion Off stops it.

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

## Quick start

You need [Bun](https://bun.sh) 1.2 or newer.

```bash
git clone https://github.com/forgoneops/csr0Sev.git caesar
cd caesar/core/shell-screen
PORT=4817 bun run start
```

Open <http://127.0.0.1:4817/>. The first-run setup checks your machine and connects the agents it
finds. The server binds to `127.0.0.1` only.

### Native app

The native window is Tauri 2 with the screen embedded. It needs Rust (Cargo) and, on Linux,
`webkit2gtk-4.1`.

```bash
bun run build          # native/build.sh
```

Packaging scripts: AppImage, Debian package and Arch `PKGBUILD` in `packaging/`, Windows x64 in
`packaging/windows/` (see its README).

## Development

```bash
bun run typecheck      # TypeScript, no emit
bun run test:all       # unit and integration tests
bun run gates          # release gates (run bun run build first)
sh core/shell-screen/test/browser/run.sh   # real-browser E2E, needs Chromium
```

Release gates check for leaked consumer data, rounded corners, embedded asset parity, a binary smoke
test and brand purity. The E2E suite runs 15 scenarios at desktop (1440 px) and phone (390 px) sizes.

### Layout

| Path | What it is |
|---|---|
| `core/shell-screen` | The app: Bun host and the plain HTML/CSS/TypeScript screen |
| `core/*` | Services: workspaces, chat, connectors, brain, operations, egress, secrets, setup, updater and more |
| `modules/` | Optional Desk modules, each sandboxed |
| `themes/` | Neo-Roma and Neutral |
| `native/` | Tauri 2 shell |
| `packaging/` | Linux and Windows packaging |

## Status

Version 0.1.0: early, usable, and moving fast. Expect rough edges and breaking changes before 1.0.
See [CHANGELOG.md](CHANGELOG.md).

## License

CAESAR is free software, made by people for people, and it stays free.

- **Code:** [GNU AGPL-3.0-or-later](LICENSE). Use it, change it and share it, for any purpose,
  forever. If you distribute a modified CAESAR, or run one as a network service, you must give your
  users its complete source under the same license. Nobody can turn CAESAR into a closed product.
- **Name and brand:** the CAESAR name, emblem, the Caesar character and "Apps Together Strong" are
  not covered by the code license. Forks are welcome under their own name. See
  [TRADEMARKS.md](TRADEMARKS.md).
- **Artwork:** the Neo-Roma backgrounds and banners in `themes/neo-roma/art/` were generated with AI
  for CAESAR and ship with it under the same terms as the code.
