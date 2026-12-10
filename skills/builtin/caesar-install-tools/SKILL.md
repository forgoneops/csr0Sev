---
name: caesar-install-tools
description: "Use when an agent runtime (Hermes, Claude Code, Codex, OpenCode, Ollama) is not detected and the operator needs setup guidance, or asks what first-run Setup checks. Triggers: zainstaluj, install, brak narzedzia, first run, pierwsze uruchomienie, nie wykryto, tools not found."
---

# Missing tools: detect, guide, check

CAESAR detects what is on the machine and shows guidance. It does not install tools itself. **Detection is not consent.**

## The flow
1. `POST /api/setup/detect` reports which runtimes and binaries are present or missing (presence only, never the contents of login files).
2. The Setup wizard and Doctor (`GET /api/setup/doctor`, `GET /api/setup/guide?lang=en|pl`) show the fix for each missing item.
3. The operator installs the tool with its official instructions, in their own terminal. Then re-run detection.
4. `POST /api/setup/prove` checks that a runtime really answers.

Code: `core/setup/src/{agents,detect,guide}.ts`. Connectors for the supported runtimes are in `core/connectors/`.

## Rules (hard)
1. **Operator only.** An agent never installs a tool. Show the official command and let the operator run it.
2. Anything that needs `sudo` or system packages is the operator's call in their own terminal.
3. Signing in is the operator's step (`claude`, `codex login`, the runtime's own flow). Do not try to log in.
4. Never pipe a downloaded script into a shell for the operator.
