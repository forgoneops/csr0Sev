---
name: caesar-build-loop
description: "Use for any CAESAR build task from start to finish: plan the step, build it, verify, commit with explicit paths, report. The loop that keeps work moving and honest. Also: 'jak budowac', 'workflow', 'plan krok po kroku'."
---

# The build loop

1. **Read the plan** and the task's current handoff note. Take the next step you own. Do not widen it. If you find a bigger problem, add it to the plan as a new step.
2. **Say what "done" is** before writing code: the check from the plan row (a function you can run, not a file that exists).
3. **Build small.** Shell work is in `core/shell-screen/`; other work in the module or core package the plan names. No invented data. Our icons and controls only.
4. **Verify** in a real browser for UI work: `core/shell-screen/test/browser/run.sh`. Fix what breaks. A step that fails its check is not done.
5. **Test and gate**: `bun run typecheck`, `bun run test:all` (all green), `bun run gates`.
6. **Commit** only the files you changed, by explicit path. One step, one commit, a message that says what changed and why. Follow the project's own rule for which branches you may commit and push to, and never touch `main` unless the owner says so.
7. **Record**: update the plan row's status and add the result to the current handoff note: what you changed, where, how you tested it, what is still missing. Say plainly what you did not verify.
8. **Hand over** when a limit hits: the plan and the handoff are the hand-over. The next worker starts from them, not from chat.

## Never without the owner's yes
Posting or sending anything to people, deploying, restarting a running core, creating or pushing a repo, merging his data, installing outside skills, a client update.
