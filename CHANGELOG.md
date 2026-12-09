# Changelog

All notable changes to CAESAR. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and the project uses [Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-12-09

First public release. Code under AGPL-3.0-or-later; CAESAR name and brand under [TRADEMARKS.md](TRADEMARKS.md).

### Operations cockpit
- One screen for the crew, the board (queued, running, review, done), missions and a *Waiting for You* lane.
- Cockpit layout from 1200 px: spend across the top, then crew, work and waiting side by side.
- Live crew status: working agents glow and pulse in the primary palette colour, waiting agents in the
  secondary colour.
- AI spend per day and month in USD and PLN, monthly budget with alerts.
- Live updates over Server-Sent Events, with an 8-second keepalive so idle streams are not cut.

### Chat and connectors
- One chat for every engine: Hermes, Claude Code, Codex and Antigravity built in.
- Custom connectors: any OpenAI-compatible HTTP endpoint, any command-line agent, any webhook.
- MCP server registry (stdio and HTTP).
- `@` crew mentions, `/` commands, attachments and voice input.
- Any connector can be set as primary or switched off.

### Brain
- Local Markdown vault shared by every agent.
- Agents submit proposals instead of editing owner notes; timed edit grants for a single note.
- Memory map from real `[[links]]`, inbox, optional sync to a server you own.

### Desk modules
- Board, Crew, Terminal, Widgets, Marketplace, Devices, Business, Missions, Desktop control, Engines,
  Voice, Media, Mail and Calendar (CalDAV, RFC 5545), Skill Vault, Automations, MCP Servers, Diff Review.
- Modules are sandboxed and verified by SHA-256 before they load.
- Plan runner splits multi-step plans into fresh sessions with Brain checkpoints between steps.

### Workspaces and setup
- Widget pages with versioned layouts, atomic saves and recovery from corrupt state files.
- First-run setup: machine check, agent detection, model choice, migration from an older install.
- Command palette (Ctrl K).

### Security
- Outgoing network calls denied by default, allowed per target.
- Connector HTTP calls refuse redirects.
- Credentials in the OS keyring first.
- Computer control off until enabled, with an audit log.

### Appearance
- Neo-Roma theme with cut corners, glass buttons and generated Roman art; Neutral theme.
- Palettes: Ember, Neon, Ice, Aurum.
- Animated code rain behind the app that follows the palette and speeds up while agents work.
- Appearance panel for theme, palette, motion (Full, Reduced, Off) and language (English, Polish).
- Phone layout from 390 px with bottom navigation; installable PWA.

### Platform
- Native Tauri 2 window with the screen embedded; Bun server binds to 127.0.0.1.
- Packaging: AppImage, Debian, Arch PKGBUILD; Windows x64 build script.
- Release gates: consumer leak, zero border radius, embedded asset parity, binary smoke, brand purity.
- Real-browser E2E: 15 scenarios at 1440 px and 390 px.

[0.1.0]: https://github.com/forgoneops/csr0Sev/releases/tag/v0.1.0
