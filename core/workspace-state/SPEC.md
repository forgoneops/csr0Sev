# Piece 2 build spec: local workspace state storage

Status: build specification (Codex; P2-28 replaced and P2-28a added by claude-a). Open choices: the recommendations are accepted.

## Purpose and boundary

Piece 2 is a small local HTTP server module that loads and persists the `State` defined by `core/workspaces`. It accepts one workspace-core change per request, checks `baseVersion`, and makes successful changes durable before reporting success. The module does not implement UI, window state, plugin behavior, or a second workspace/layout rules engine.

The core module is the authority for workspace and dashboard behavior. Relevant inputs are `core/workspaces/SPEC.md` and `README.md`; contract clauses S-01 through S-05; and the shell catalogue's server-side settings rows, especially CSH-1520 through CSH-1525, CSH-1543, CSH-1545 through CSH-1548, CSH-1581 through CSH-1582, and CSH-1603 through CSH-1607. The old settings route uses a schema-parsed top-level patch and can lose concurrent writes because requests merge from the same earlier snapshot (CSH-1521, CSH-1525). Piece 2 uses a serialized, base-version-checked state change instead.

## Numbered requirements

Each rule below is independently testable. Tests use a temporary storage directory and a fake clock/file-operation adapter where deterministic failure or time behavior is needed. “Current state” means the last state successfully committed to the storage file.

### State and load

**P2-01 — State format.** Store exactly one JSON-serialized `core/workspaces.State` value in the configured state file. Example: loading `{"version":4,"active":"main","boards":[{"id":"main","name":"Main","layouts":{"desktop":[],"tablet":[],"phone":[]}}],"future":7}` returns a state whose `version` is `4` and whose unknown `future` field remains `7` after a later successful save.

**P2-02 — Missing file.** If the configured file does not exist, `load()` returns `{version:0, active:"main", boards:[{id:"main", name:"Main", layouts:{desktop:[], tablet:[], phone:[]}}]}` with no recovery warning, and does not create a file until a successful state change. A subsequent GET returns that state.

**P2-03 — Valid JSON normalization.** If the file contains valid JSON, pass the parsed value to `core/workspaces.loadState` and retain its resulting state, including every `loadRecovery` entry. Example: a state with an unknown active id returns active `main`, and its original active id is present in `state.loadRecovery`; GET returns that same recovery entry.

**P2-04 — Preserve malformed-but-parseable data.** Do not add a storage-layer schema parser that strips fields before `loadState`. Example: a board with `futureBoard:"x"` and an item with `futureItem:9` are both present after GET and after a successful rename change. Any field or record that `loadState` must normalize or quarantine remains in its recovery list as specified by core.

**P2-05 — Invalid JSON is kept aside.** If the file bytes are not valid JSON, do not overwrite or delete them. Move the exact original bytes to a unique sibling recovery filename, then return the P2-02 initial state with a recovery report containing `kind:"invalid_json"` and the backup path. Test input bytes `{"version":` must remain byte-for-byte equal in the reported backup; the live state file must not be written during load.

**P2-06 — Recovery-name collision.** If the selected backup path already exists, choose the next unused suffix without replacing it. With fake time fixed at `2026-11-29T12:00:00.000Z` and existing `workspaces.json.corrupt-2026-11-29T12-00-00-000Z`, malformed input is kept at `workspaces.json.corrupt-2026-11-29T12-00-00-000Z.1`; the pre-existing backup bytes stay unchanged.

**P2-07 — Recovery failure.** If the invalid file cannot be moved aside, fail startup/load with a typed storage-recovery error that includes the original file path and underlying I/O cause. Leave the original bytes untouched and do not create a replacement live file. Example: injected rename `EACCES` yields `storage_recovery_failed`, and rereading the original path returns the original bytes.

**P2-08 — Read failure.** If reading an existing file fails for a reason other than `ENOENT`, do not treat it as a missing file. Return a typed `storage_read_failed` error and leave the file untouched. Example: injected `EACCES` returns `storage_read_failed`, not the empty P2-02 state.

**P2-09 — Recovery reporting.** `GET /api/workspaces/state` returns `{ok:true, state, recovery}`. `recovery` contains any corrupt-file backup report plus the current `state.loadRecovery` entries; it is `[]` for a clean initial state. Example: after P2-05, GET includes the exact backup path; after P2-03, GET exposes the invalid-active recovery entry. Recovery values are not redacted or reconstructed by the storage layer.

**P2-09a — Existing backup reporting.** At startup, discover existing files matching this store's corrupt-backup naming pattern and report their paths through GET even when the live file is missing. Example: after a P2-05 archive and a server restart, GET's `recovery` still lists the original backup path.

### Versioned changes and errors

**P2-10 — One change per request.** `POST /api/workspaces/change` accepts one JSON object with a `baseVersion` and one tagged `change`, applies exactly one matching core function, and returns one result. Example request `{"baseVersion":0,"change":{"type":"createBoard","id":"ops","name":"Ops"}}` returns one state at version `1` with `ops` last and active. Reject an absent, unknown, or multi-change operation body with HTTP 400 `{ok:false,error:"invalid_request"}`; state and file remain unchanged.

**P2-11 — Supported change tags.** The `change.type` tags are `createBoard`, `renameBoard`, `deleteBoard`, `selectBoard`, `selectBoardById`, `addItem`, `moveItem`, `resizeItem`, `removeItem`, `swapItem`, `resetLayout`, and `moveWidgetToBoard`. Each tag accepts the non-version arguments of the corresponding public core function. `selectBoard` takes a one-based position for the 1..9 keyboard shortcut range; `selectBoardById` selects any board by stable id, including positions 10..20. Example `{"baseVersion":1,"change":{"type":"selectBoardById","id":"board-20"}}` selects `board-20`. An unknown tag returns P2-10's `invalid_request` without writing.

**P2-12 — Trusted availability input.** For layout operations, the server supplies the `available` widget-id set from a trusted host callback; the request body cannot override it. Example: when the host callback returns `["clock"]`, a request attempting to add widget `weather` is processed as unavailable and returns the core's `unavailable` error, with no write.

**P2-13 — Base-version match.** Compare request `baseVersion` with the current committed state's `version` immediately before applying the operation. If they differ, return HTTP 409 `{ok:false,error:"conflict",state:<current state>}` and do not invoke the operation or write the file. Example: stored version `7`, request version `6` returns version `7` in the response and preserves the exact file bytes.

**P2-14 — Serialize concurrent requests.** Serialize the version check, core operation, and persistence commit for requests handled by one server instance. Given two simultaneous requests with `baseVersion:0`, where one creates board `a` and one creates board `b`, exactly one returns success with version `1`; the other returns P2-13 conflict with version `1`. Final disk and GET state contain only the winner's board.

**P2-15 — Core errors are non-mutating.** If the core returns `{ok:false,error}`, return that error and the current committed `state`, with no file write or version change. Example: from version `0`, create a second board with id `main` returns `{ok:false,error:"id_taken",state:<version 0 state>}`; file bytes remain identical.

For error status codes, malformed requests return 400, `conflict` returns 409, core `not_found` returns 404, other core refusals return 422, and storage failures return 500. Tests assert both status and response body.

**P2-16 — Successful change response.** A committed change returns HTTP 200 `{ok:true,state:<committed state>}` and includes any extra core result fields such as selected `board`. Example: successful `selectBoard` returns its selected board and the committed state.

**P2-17 — No-op core result.** If the core returns success with the same state/version for a no-op (such as selecting the already active board or swapping at an edge), return success with that unchanged state and do not rewrite the file. Test by asserting unchanged version, byte-for-byte file contents, and `{ok:true,...}` response.

**P2-18 — Failure tells the caller what remains saved.** Every failed change response includes the current committed `state` and a stable `error` code. This lets the client discard its optimistic draft and restore the last saved value (contract S-01). For a stale request the error is `conflict`; for a core validation refusal it is the core error; for persistence failure it is `storage_write_failed`.

**Clarification (claude-a, 2026-11-29).** P2-18 applies to failures of a well-formed change request (conflict, core refusal, write failure). Responses for `locked`, `guard_failed`, `host_forbidden`, `origin_forbidden`, `invalid_request`, `too_large` and unknown routes carry no state, as in the P2-10 and P2-28 examples: a refused caller must not receive stored data.

### Atomic persistence

**P2-19 — Atomic replacement.** Write a complete serialized state to a uniquely named temporary file in the same directory as the live state file, flush and close it, then atomically rename it over the live file. Never write the live file incrementally. A test that interrupts before rename must observe the old complete JSON in the live path and may observe only a removable temporary file; it must never observe a partial JSON prefix.

**P2-20 — Persist before acknowledging success.** Do not update the in-memory committed state or return success until the atomic rename has completed. Example: if writing or flushing the temporary file fails before rename, return HTTP 500 `{ok:false,error:"storage_write_failed",state:<old state>}`; GET still returns the old state and the old live file bytes are unchanged.

**P2-21 — Failed commit preserves recovery data.** If a state contains unknown fields or `loadRecovery`, a failed write cannot clear them from memory or disk. Example: load a state with `future:9`, inject a temporary-file write failure during renameBoard, then GET still contains `future:9`, and the original file still contains its original recovery data.

**P2-22 — Commit after rename.** Completion of the live-file rename is the logical commit point. If directory-flush support is used and a post-rename flush reports an error, the server must not claim that the old state was restored: return HTTP 200 `{ok:true,state:<new state>,durabilityWarning:"directory_sync_failed"}`, keep memory equal to the renamed file, and log/report the flush error. Test: injected directory-flush failure after rename yields the new board in both GET and file, plus the warning.

**P2-23 — Temporary-file cleanup.** On a failure before rename, close and remove that attempt's temporary file where possible. Do not remove the live state file or any corrupt-file backup. Test: injected flush failure leaves no matching temporary file and leaves the old state readable.

**P2-24 — File permissions.** Create the state file and temporary files with owner-only read/write permissions where the platform supports POSIX modes (`0600`). Test on POSIX: resulting mode is `0600`; on other platforms, test that the file is created using the platform's most restrictive supported default and document that result.

### Server boundary

**P2-25 — Loopback default.** Bind to `127.0.0.1` by default. A default server must not listen on `0.0.0.0`, `::`, or a non-loopback interface. Test by starting with default options and asserting the reported bound address is `127.0.0.1` and a connection via a non-loopback interface fails.

**P2-26 — Remote bind requires explicit opt-in.** A non-loopback bind is refused unless the caller explicitly sets `allowRemote:true` and supplies the bind address. Test: `host:"0.0.0.0"` without the opt-in fails startup with `remote_bind_requires_opt_in`; with explicit opt-in it binds only to the requested address.

**P2-27 — Same-origin and no wildcard CORS.** Do not emit `Access-Control-Allow-Origin: *`. If an `Origin` header is present, accept only the exact server origin; reject a different origin with HTTP 403 `{ok:false,error:"origin_forbidden"}`. Test requests from `http://evil.example` and `http://127.0.0.1:port` produce 403 and 200 respectively.

**P2-28 — Injected guard (claude-a, replaces the draft: the new product has no shell guard yet).** The server takes an `authorize(request)` callback and calls it before every request, before reading the body or touching state. A false result returns HTTP 401 `{ok:false,error:"locked"}` and changes nothing; a thrown error returns 500 `{ok:false,error:"guard_failed"}` and changes nothing. Default when no callback is given: allow on a loopback bind; startup with `allowRemote:true` and no callback fails with `remote_requires_guard`.

**P2-28a — Host check (claude-a).** On a loopback bind, a request whose `Host` header is not `127.0.0.1:<port>` or `localhost:<port>` is refused with HTTP 403 `{ok:false,error:"host_forbidden"}` before anything else (protects against DNS rebinding). The same check applies to GET and POST. A POST whose content type is not `application/json` is refused with 400 `invalid_request`. A request body over 256 KiB is refused with 413 `{ok:false,error:"too_large"}`.

**P2-29 — Scope of concurrency.** One server instance owns a configured state file. All request concurrency within that instance is covered by P2-14. A second store instance in the same process that opens the same canonical file path returns `storage_in_use` and does not serve requests. Cross-process locking is outside this piece; the implementation report must say it does not guarantee cross-process conflict safety. Test: opening the same path twice in one process yields one active owner and a `storage_in_use` error for the second.

**P2-30 — No unrelated settings writes.** The module reads/writes only its configured workspace state file and does not route state through the legacy `/api/settings` shallow-patch path or save caller drafts without an explicit POST. Test with spies: one change performs no request or write to the settings endpoint/store; with no POST, a changed caller-side draft leaves the file byte-for-byte unchanged.

## Open choices and recommendations

1. **Default state path.** Recommendation: configurable `stateFile`, defaulting under the application's existing user-data directory to `workspaces.json`; tests always pass a temporary path. Do not hard-code a repository path.
2. **Backup naming and retention.** Recommendation: sibling `workspaces.json.corrupt-<UTC timestamp>[.<n>]`, never overwrite; retain all backups until a separate retention policy is approved. This preserves the user's original bytes and makes P2-05/06 deterministic with an injected clock.
3. **HTTP server framework.** Recommendation: use the runtime already used by the core server (Bun/Node APIs as applicable), with a small injected filesystem adapter for failure tests; add no UI and no runtime dependency solely for this module.
4. **Directory flush.** Recommendation: flush the temporary file before rename and the containing directory after rename where supported. Treat a post-rename directory-flush failure as P2-22 warning because the rename has already committed.
5. **Inter-process ownership.** Recommendation: keep this piece explicitly single-process, as P2-29 states. If multi-process launches become a supported use case, add a separate OS-backed lock requirement and stale-lock recovery design before implementation.
6. **Remote access.** Recommendation: keep loopback-only. Require a deliberate config flag for remote binding and document that the operator is responsible for network controls; do not expose remote binding through a browser setting.

## Source alignment

- Contract S-01 maps to P2-15, P2-18, and P2-20: failures restore/report the committed value.
- Contract S-02 maps to P2-13 and P2-14: stale/concurrent changes return a conflict to the loser.
- Contract S-03 remains a caller/UI rule; this module accepts a save request only when the caller submits it and does not persist keystrokes itself.
- Contract S-04 maps to P2-03 through P2-09: usable state can load while malformed source is retained and reported. Invalid JSON is backed up as bytes rather than overwritten with defaults.
- Contract S-05 maps to P2-01, P2-04, P2-21: unknown state fields survive load and successful or failed saves.
- Core workspaces rules W1-W8, V1, G1-G11, U1-U6, M1-M4, and R1 stay implemented by `core/workspaces`; the storage module dispatches to those functions and does not reinterpret their results.

## Required verification

The piece 2 implementation is complete only when its test suite covers every P2 rule with the concrete input and expected output stated above, includes a two-request concurrency test and injected pre/post-rename failures, and passes alongside the existing `core/workspaces` tests. The implementation report must include the bound address, configured state path policy, corrupt-file backup behavior, and any platform durability/permission limits.
