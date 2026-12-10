---
name: caesar-isolation
description: "Use when the operator asks what a CAESAR module or agent can reach (files, network, secrets), about bubblewrap or sandboxing, egress grants, or when a module cannot find a file or host it expects. Also: 'izolacja', 'sandbox', 'czy modul widzi moje pliki'."
---

# Isolation: modules and egress

## Module sandbox (`core/modules/src/sandbox.ts`)
Every module call made through `ModuleHost.invoke` runs inside a **bubblewrap** (bwrap) sandbox. The built-in shell handlers call module code in-process and are not covered by it:
- **Files:** an empty root with only `/usr` (and its lib/bin links), the Bun binary and the module's own folder, all read-only, plus a small size-capped tmpfs at `/tmp`. No `/home`, no `/etc`, no host `/tmp`. Host files and secrets do not exist inside.
- **Network:** its own empty network namespace, unless the manifest grants `network:egress`. Grants are declared in the module manifest (`ui:panel`, `ui:livebar`, `storage:scoped`, `chat:command`, `events:subscribe`, `network:egress`).
- **Environment:** cleared. Only `PATH`, `HOME=/tmp`, `TMPDIR=/tmp` and the run's own settings.
- **Process:** all namespaces unshared, killed with its parent and on timeout.
- **Fail closed:** if bwrap is missing or cannot create namespaces, the module does not run. There is no unsandboxed fallback.

## Egress (`core/egress/`)
Outbound connector calls go through the egress guard. Grants are exact host plus trigger pairs, with no subdomain inheritance. A destination seen for the first time is stored as disabled, so the owner can review it. The owner reads and switches grants through `GET` and `PUT /api/egress/policy` (owner-only).

## Check it, do not assume it
Read the setup doctor's result (`core/setup/src/doctor.ts`) for whether bwrap works on this machine. Never tell the operator isolation is on without reading it.

## What it does not cover
- Agent runtimes (Claude Code, Codex and so on) have their own permission models. This skill does not describe them; check the runtime's own settings.
- The operator's own terminal is a separate surface (`caesar-terminal`).

## When something breaks
A module that cannot read a host file or reach a host is working as designed. Ask for the right grant in the manifest or the owner's egress switch. Granting is the owner's decision, never an agent's.
