---
name: caesar-web-qa
description: "Use when verifying a rendered web UI, including the CAESAR shell, before calling it done. Capture evidence at real viewports, measure instead of eyeballing, and report what was not checked."
---

# Web QA (evidence before "done")

## When to Use
Rendered QA of a built or served web UI, including the CAESAR shell (`core/shell-screen/`). Run it against an isolated instance with its own data directory, never against someone's live data.

Related: [[caesar-premium-gate]], [[caesar-ui-review]], [[caesar-web-build]].

## Steps
1. **Rebuild after the last source edit** and check the served assets reflect it. A live build and a `dist` that match each other can both be stale.
2. **Run the shell browser harness** for the shell: `core/shell-screen/test/browser/run.sh` (every scenario at 1440 and 390, on a fresh server, output in a temp dir). Add a scenario for a new surface rather than testing by hand once.
3. **Viewports:** capture every width the task names (if 390 and 320 are both named, capture both), plus 428 and 1440 as baselines. Cover each theme and palette, and motion off and full.
4. **Measure, do not eyeball.** Read back `innerWidth`, document and body `scrollWidth`, and the bounds and overlap of key elements. For fixed docks and launchers, compute the rectangle intersection with visible controls at the initial scroll and after scrolling: zero overflow does not rule out occlusion.
5. **Touch targets:** measure every one, including text inputs and form actions (44x44 minimum). A global `!important` coarse-pointer rule can override component CSS, so computed geometry is the evidence, not the source. For `(pointer: coarse)` rules, enable touch emulation and verify `matchMedia('(pointer: coarse)').matches`.
6. **Settle first.** Wait for transitions and re-renders to finish before reading computed colours, `aria-expanded` or counts; a same-turn read can show the previous state.
7. **Virtual keyboard:** at each phone width focus a chat input, emulate a smaller `visualViewport.height`, assert the composer fits. Restore the height without blurring first and assert the keyboard state clears while focus stays; then blur and assert again.
8. **Worst case:** long names, empty, many items, no JS, no network for fonts (see [[caesar-ui-stress]]).
9. **Lighthouse** on throttled mobile, a keyboard-only pass, a reduced-motion pass.
10. **Claims check:** every number, name, logo and quote on the page has a source or is a visible placeholder. Review copy with [[caesar-no-slop]].
11. **Report** with screenshots, before and after, and what you did not check. Statuses: prepared, generated, checked, approved, published; only the operator approves and publishes.

## State-safe browser review
- Use an isolated instance with throwaway data. Do not read or insert into real chat history or settings.
- Authenticated checks: same-origin `fetch(..., { cache: "no-store" })`, return status, headers and stable markers only. If a route shows private values, assert booleans, counts and geometry, never print the values, and skip screenshots that would expose them (say so).
- Block non-read requests by default. If an interaction needs a write response, intercept that exact endpoint in memory, return a synthetic response, then confirm the real state is unchanged. Never send a real write just to prove it works.
- Before dismissing onboarding, tours or update prompts, check whether dismissal persists. If you cannot guard the prior state, leave the prompt open and mark the visual pass partial.
- If the shell does not mount, report API and bundle evidence separately and mark the rendered pass partial. A correct DOM behind a boot, error or transition overlay is not a clean pass; wait and recapture. Startup markup is in `core/shell-screen/index.html`.
- Route audits: list the real routes first, then build a route x tab or state x viewport x theme x language matrix. Record the state and exact PNG path per row, verify PNG dimensions from the files, and leave missing cells open instead of submitting partial evidence as complete.
- Scrollable tab rails: compare the selected tab's rectangle with the rail at phone width and exercise a route change.
