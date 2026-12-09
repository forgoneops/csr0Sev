# Caesar workspace state server

Local, dependency-free Bun module for loading, validating and durably saving the shared workspace `State`. The state and every workspace/layout rule come from `../workspaces/src/index.ts`; this module handles persistence, serialization and the HTTP boundary only. It has no UI.

## Run

- `bun test` runs the P2 rule tests. Each test creates an isolated temporary directory.
- `bun run build` compiles the server launcher to `dist/caesar-workspace-state-server`.
- `bun run start` starts that built server on `127.0.0.1` and prints its address and state endpoint. Stop it with Ctrl+C. Set `CAESAR_WORKSPACE_STATE_FILE` to choose a writable state-file path instead of the per-user default.

## API

`createWorkspaceServer(options)` returns the Bun server plus its bound `host`, `address`, `port`, configured `stateFile`, and `close()` method.

- `GET /api/workspaces/state` returns `{ ok, state, recovery }`.
- `POST /api/workspaces/change` accepts `{ baseVersion, change }`, where `change.type` is a public core operation.

Options include `stateFile`, `host`, `port`, `allowRemote`, `authorize`, `available`, `clock`, and the injectable `io` adapter. Layout availability always comes from `available()` on the host; body values are ignored. The default file is `workspaces.json` under the app's user-data directory. The default bind is `127.0.0.1`; remote binds require explicit opt-in and an authorization callback.

State changes are serialized per server instance and committed through a synced sibling temporary file and rename. Corrupt JSON is preserved under a unique `.corrupt-<UTC timestamp>` sibling name and reported on GET. Ownership is enforced within one process only; concurrent separate processes are not protected. POSIX files are created mode `0600`; directory sync is best effort, and a failure after rename is reported as `durabilityWarning` because the state is already committed.
