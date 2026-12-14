## What changed

<!-- Describe the user problem and the resulting behavior. -->

## Scope

- [ ] This change is focused and does not include unrelated cleanup.
- [ ] User-facing documentation is updated where needed.
- [ ] No CI, release, packaging, or deployment behavior changed unless this PR is specifically about it.

## Verification

List the exact commands and results. Do not check an item that was not run.

- [ ] `bun run typecheck`
- [ ] Relevant targeted tests: <!-- command and result -->
- [ ] `bun run test`
- [ ] `bun run test:all` (when the change affects integration or slice behavior)
- [ ] Browser E2E or native build, if relevant: <!-- command and result -->

Not run and why:

## Privacy and security

- [ ] Tests use synthetic data and temporary or isolated state.
- [ ] No real credentials, account data, chat history, profile files, personal paths, or identifying logs are included.
- [ ] No external calls were added to tests. Any connector egress remains explicitly approved, and redirects remain refused.
- [ ] Host/Origin checks, owner authorization, and approval boundaries are preserved.
- [ ] Privacy, security, migration, and data-retention effects are described above or marked not applicable.

## Related issue

<!-- Link an issue, or write "None". -->
