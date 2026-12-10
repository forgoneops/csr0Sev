# CLI-backed module integrations

Use this workflow when a CAESAR module wraps an installed command-line tool for reading or changing state.

## 1. Establish the installed contract

- Resolve the profile or account from the setting CAESAR actually uses; run read-only commands against that exact target. Do not rely on the CLI's ambient default.
- Run `--help` for every operation the UI will expose. If help does not establish output or mutation semantics, inspect the installed CLI source; never infer them from a test fixture.
- Capture a representative read-only output, including the empty result and any warning rows.

## 2. Make parser tests reflect reality

- Turn observed output into a sanitized fixture: replace IDs and names, but keep framing, whitespace, ANSI behavior, line endings, optional fields, and warning text shape.
- Write a regression test for the observed format first and run it red before changing the parser. Also cover the empty result and at least one optional or warning case.
- Keep empty-state recognition narrow. A CLI error, unknown banner, malformed row, or truncated output must stay an error, not look like an empty list.
- Keep meaningful optional data (warnings, overdue status, summaries). Keep configuration state (enabled, paused) separate from execution state; label a run only when the CLI explicitly says it is running.

## 3. Mutate atomically and verify

- Pass a string argv array to the process API, never a shell command string. Validate IDs and inputs, but keep multiline text as one argv value when the CLI accepts it.
- Prefer the CLI's native safe or atomic options (for example create-paused in one command) over create-then-change, because a scheduler can fire in the gap.
- In tests, use an argument builder or a fake executable; never create, edit, run, or remove a real scheduled job as a test.
- After a user-triggered mutation, re-read the exact affected ID and assert the requested postcondition before reporting success. Prefer an ID returned by the CLI over diffing before and after lists.
- If the post-mutation read fails, report the outcome as uncertain and name the safest recovery action; do not claim the change was confirmed.
