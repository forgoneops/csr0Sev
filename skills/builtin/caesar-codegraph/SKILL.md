---
name: caesar-codegraph
description: "Use before a code task or a review: how to map CAESAR's own source with search, which files to read first, which tests a change can reach, who imports a file. Every answer is a hint, not proof."
---

# Codegraph (method)

A way to map this repository (TypeScript) before you change it. No special tool: `rg` and the test files tell you most of it. Read only; every answer is a hint, not proof.

## When to use it
- **Before briefing a coder:** find the files the task touches (`rg --files`, then `rg "<word from the task>"`) and put the top few in the brief. Smaller briefs, fewer blind searches.
- **Before saying a change is tested:** map the diff (`git diff --name-only`) to the tests that import or exercise those files. Run those first, then `bun run test:all` before anything is called done.
- **Before deleting or moving a file:** `rg "<file name without extension>"` for imports, runtime references and `manifest.json` entries. No hit does not mean unused.
- **When asked how the code fits together:** open the entry points of the area (`core/<area>/src/index.ts`, `modules/<id>/manifest.json`).

## Rules
1. **A hint, not evidence.** Do not write "verified", "reviewed" or "safe" because a search came back empty.
2. **Blind spots are real.** Modules are loaded from manifests and host registration, not only by static import. Computed imports and spawned scripts are missed by search. A test that builds a path is not linked to it.
3. **"No test reaches these files" is a finding to report,** not a pass.
4. **Read, never edit,** while mapping.
5. If the repo has no file for the idea yet (a feature not built), say so; show the nearest neighbours, not an invented answer.
