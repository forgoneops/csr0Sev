---
name: caesar-ledger
description: "Use whenever you claim that work was done, tested, reviewed or shipped. A claim is only as strong as the evidence you observed. Prepared is not observed."
---

# Evidence before claims

CAESAR Evolved has no separate evidence ledger. The rule still holds: a report, a mission update or an approval request is only as strong as what you actually saw.

## Rules
1. Do not write "done", "passed", "merged", "verified" or "ready" unless you observed it in this session: a test run, a diff, a build, a command's output, a response from the real service.
2. Cite the proof next to the claim: the command and its result, the file and line, the run or job id. "bun test: 237 passed" beats "tests pass".
3. Someone's own report about their own work (a crew member, a tool, an earlier session) is not proof. Check it, or say it is unchecked.
4. If you did not run it, say what is prepared and what is not run yet.
5. Report failures and gaps as plainly as successes. A failed run is evidence too.
6. A correction is a new statement that names what it replaces. Do not quietly rewrite an earlier claim.
7. Store references and short claims, never message text, file contents or secrets.

## Where the proof lives
Use the surface that owns the claim: the test output for tests, the diff for code changes, Operations for runs and jobs, the mission or board card for task status, Approvals for decisions the owner made. Business goals (`GET /api/business`) carry a status and progress the owner sets; do not mark one done without evidence you can cite.
