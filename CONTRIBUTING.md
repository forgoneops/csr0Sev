# Contributing to CAESAR

Thanks for helping improve CAESAR. It is a local-first, single-operator workspace for AI agents. Keep changes focused on that purpose and preserve the security boundaries described in the README.

## Before you start

- Start a focused branch from `main`. Check existing issues and pull requests before starting substantial work.
- For a large change, open an issue first so the intended behavior and scope are clear.
- Keep pull requests small enough to review. Include the user problem, the behavior changed, and any trade-offs.
- Do not include generated build output, local profile data, chat history, credentials, or personal machine paths.

## Development setup

The project uses Bun 1.2 or newer. TypeScript development checks need the repository's development dependencies. From the repository root:

```bash
bun install --frozen-lockfile
bun run typecheck
```

To run tests, use the narrowest relevant command first. Examples:

```bash
(cd core/connectors && bun test)
(cd core/shell-screen && bun test)
```

The repository test scripts are:

```bash
bun run test       # core package tests
bun run test:all   # core tests plus integration and slice tests
```

For a browser end-to-end pass, Chromium is required:

```bash
sh core/shell-screen/test/browser/run.sh
```

For a native build, `bun run build` runs `native/build.sh` and requires Bun, Rust/Cargo, and on Linux `webkit2gtk-4.1`. The native build script uses Cargo offline; dependencies must already be available locally. Release gates are run with `bun run gates` after a successful build. Do not describe a check as passing unless you ran it and saw it complete successfully.

## Privacy and safe testing

CAESAR stores workspace content and settings in local files. When preparing a bug report or test fixture:

- Use synthetic names, messages, model IDs, and credentials. Never use a real account or API key in a test.
- Do not attach profile directories, chat exports, Brain notes, logs, screenshots, crash dumps, or environment files unless you have checked and removed private content.
- Redact usernames, home-directory paths, hostnames, tokens, and other identifying details from logs. Share only the smallest relevant excerpt.
- Keep tests isolated. Use temporary directories and loopback fixtures; do not make real provider calls or contact external services.
- Do not run tests against another person's profile or production data.

## Security boundaries

Security behavior is part of the product contract. A change must preserve loopback-only hosting, Host and Origin validation, owner checks, explicit per-target egress approval, redirect refusal, and approval gates for irreversible actions. Egress is denied until the operator allows the exact target. Never add a test or implementation path that silently bypasses those checks.

Secrets belong in the OS keyring where available, with the documented restricted local-file fallback. Never put secrets in source, command-line arguments, logs, fixtures, screenshots, issues, or pull requests. Use dummy values only.

GitHub private vulnerability reporting is currently disabled for this repository. If you need a private channel, open an issue titled “Request for a security contact” without describing the vulnerability. Wait for a maintainer to provide a private channel before sharing details. Do not test against systems you do not own or have explicit permission to assess.

## Pull requests

Use the pull request template. Include:

1. What changed and why.
2. The exact tests or checks run, with their result. List checks not run and why.
3. Any user-visible change, migration, privacy implication, or security impact.
4. Confirmation that fixtures and output contain no real credentials or private profile data.

Keep CI and release configuration changes out of unrelated pull requests. Do not publish packages or deploy builds as part of a contribution.

## License and project identity

By submitting a contribution, you agree that it is provided under the repository license, AGPL-3.0-or-later. Review `LICENSE` and `TRADEMARKS.md`. Do not imply that a contribution is an official release or use CAESAR branding to suggest endorsement.
