# Caesar shell screen

A dependency-free Bun host and plain HTML/CSS/JavaScript workspace dashboard.

Run with Bun from this folder: `bun run start`. The host binds to 127.0.0.1, serves the screen and the workspace-state API from one origin, and stores workspaces using the existing server default unless CAESAR_WORKSPACE_STATE_FILE is set.

The sample widget registry contains invented entries for planning and notes. It is intentionally not a plugin system. Workspace layout changes are sent to the core/server as versioned operations; browser drafts are not described as saved until a success response arrives.

Run unit tests with `bun test` and the real-browser checks with `test/browser/run.sh` (needs Chromium).
