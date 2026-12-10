---
name: caesar-brain-views
description: "Use when you build, change, test or explain the Tabularium (the Brain page): proposals, grants, the Memory map of real [[links]], the inbox and sync state. Also for adding a new Brain view in the same language."
---

# Brain views: Tabularium

The Brain page is Tabularium: it shows what an agent proposed, the grants, the inbox, sync state, and a **Memory map** drawn from real `[[links]]`. It is useful first; keep it plain and readable.

## Where things live
- Front end: `core/shell-screen/src/tabularium.ts` (standalone, no imports, served as-is) and `tabularium.css`.
- Data: `core/brain/src/api.ts`, mounted at `/api/brain`. Reads: `/notes`, `/note`, `/links`, `/graph`, `/proposals`, `/grants`, `/access`, `/curator`, `/sync/status`.
- The map comes from `GET /api/brain/graph` (`nodes`, `edges`). With no real links it shows an empty state; notes without links have no edges.

## Behaviour that must survive any change
- The map and lists render from the graph and notes responses only. No continuous polling.
- Every gesture has a button; touch targets are at least 44 px.
- `prefers-reduced-motion`: static, no pulse.
- Note text is untrusted data. Escape it before it goes into markup.

## Rules of the look
Use the shell's icon convention (`<span class="icon" data-icon="name">`). No emoji, no Unicode icons. No captions on art. Shipped theme art lives in `themes/neo-roma/art/`; do not add third-party pictures.

## How to check a change
1. `bun run typecheck`, then the Brain and Tabularium tests: `cd core/brain && bun test` and `cd core/shell-screen && bun test` (see `tabularium.test.ts`).
2. For layout, run the `brain-tabularium.ts` scenario in the shell browser harness (`core/shell-screen/test/browser/scenarios/`) at 1440 and 390 px. Build and serve the exact candidate first and hard-refresh; do not trust a capture from a stale build.
3. Measure the real Tabularium list and overlay elements, not guessed selectors. Check that fixed overlays do not cover controls and that buttons hit-test to themselves.
4. On a real vault, block non-GET requests, blur note titles and content in captures, and log only geometry, state and counts, never response bodies. For layout-only checks, stub the Tabularium read endpoints with empty fixtures.
5. If Brain view files are reserved by another owner, record findings for them instead of editing.

## Pitfalls seen
- A `//` comment in the middle of a long one-line statement comments out the rest of the line: use `/* */`.
- Easing with a factor above 1 diverges: clamp `Math.min(1, dt * k)`.
- A screenshot can be stale while a build is still running: take it again before trusting it.
