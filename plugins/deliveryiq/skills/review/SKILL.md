---
name: review
description: Run independent staff-engineering and security reviews over the complete diff and affected consumers, classify findings, fix only blocking ones, and re-review only when the fix needs it.
argument-hint: "[base-branch|scope|pr-url|pr-number]"
model: opus
effort: high
deliveryiq-skill: 1
aliases: pr-review, review-pr
triggers: review this PR, review the diff, review my changes, look over the pull request
inputs: PR reference or branch (optional, default current diff)
prerequisites: diff readable
outputs: findings by class and severity with file:line, evidence, impact, suggested resolution; verdict
capabilities: read, search, tracker-read
verification: each finding was checked against the code and is introduced or exposed by the change
stop-when: verdict given
follow-ups: bug-fix, implement, submit-pr
---

# Review independently

Review `$ARGUMENTS` after implementation and verification: a delivery diff, a branch, a pull request, or the current diff when none is given (`pr-review` was merged into this skill). Start from the [context manifest](../../references/context-manifest.md) when present; resolve the `review` route through the [repository adapter](../../references/repository-adapter.md) and delegate the staff pass to its project agent, or `deliveryiq:staff-reviewer` when no route exists.

1. **Range and brief.** Brief every reviewer as the [handoff contract](../../references/handoff-brief.md#reviewer-brief) says: the exact `<base sha>..<head sha>`, the criteria, the other passes on the same range, and the [reviewer findings](../../references/handoff-brief.md#reviewer-findings) rules. Never pass expected findings or the builder's self-assessment. For a delivery batch, `batch-state.mjs review-plan <batch>` gives the range and passes (one pass normally; per area plus an integration pass when large). Never review per task.
2. **Security pass** (the one trigger list). Delegate a separate pass to `deliveryiq:security-reviewer` when the diff touches authentication, authorization or permissions, tenant or object isolation, money or financial calculation, secrets or cryptography, sensitive personal data, untrusted input parsing, dependencies, or a path or symbol `task-contract.mjs reassess` flagged. Otherwise the staff pass covers security; record `security-review` evidence that says so and why.
3. **Profile.** Fast: a labeled self-review, upgraded to a staff pass when a sensitive path appears. Standard: one staff pass. Critical: staff and security passes. Parallelize independent passes.
4. **Assess.** Confirm every finding is real and introduced or exposed by this change. Reviewer findings are evidence to assess, not orders; a review does not replace runnable checks or rerun them.
5. **Fix only blocking findings** (`blocking-correctness`, `blocking-security`, `blocking-requirement`): each goes back to `implement` as a bounded correction, followed by targeted re-verification of the checks it affects (`verification-registry.mjs run --required`), never a full pipeline restart. Report `non-blocking` and `optional` findings once; never fix them automatically and never loop on cosmetic preferences.
6. **Record** each pass with `task-contract.mjs review --scope diff --kind independent|self --verdict pass|fail --blocking <n> --non-blocking <n>`. A fresh subagent is `independent`; the session reviewing its own diff is `self` and is labeled so. Record `code-review` and `security-review` evidence.
7. **Re-review.** After a failed independent review, a passing self re-review of the fix is enough when the fix touches no high-risk path or sensitive symbol (the script records `localizedFix`). Otherwise run an independent re-review of the fix range only. Review cycles are bounded by the profile budget ([adaptive delivery](../../references/adaptive-delivery.md#profiles-and-budgets)).
8. **Pull request target.** Posting review comments on a remote PR is a remote action and needs authorization for that PR; otherwise return the review locally.

Return the verdict, the findings by class and severity with file and line, and the evidence summaries. If nothing blocks, say so without inventing issues.
