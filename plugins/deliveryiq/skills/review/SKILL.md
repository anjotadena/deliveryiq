---
name: review
description: Run independent staff-engineering and security reviews over the complete diff and affected consumers, then separate blocking defects from optional improvements.
argument-hint: "[base-branch|scope]"
model: opus
effort: high
---

# Review independently

Review `$ARGUMENTS` after implementation and verification.

1. Read complete touched files, diff, tests, acceptance evidence, downstream consumers of changed interfaces, the [context manifest](../../references/graph-contract.md#context-manifest) when present, and [repository adapter](../../references/repository-adapter.md). Resolve the `review` route, invoke configured project skills, and delegate the staff pass to its project agent or `deliveryiq:staff-reviewer` when no route exists.
2. Check correctness, architecture boundaries, authorization, security, data integrity, concurrency, error behavior, backward compatibility, performance, accessibility, observability, migrations, and maintainability.
3. Validate test quality and identify behavior not covered by unit/integration/runtime evidence.
4. Delegate a separate pass to `deliveryiq:security-reviewer`; do not leak your expected findings.
5. Verify every reported issue is real and introduced or exposed by this change.
6. Report findings by `Critical`, `High`, `Medium`, or `Low`, with file/location, evidence, impact, recommended fix, and trade-off.
7. Mark Critical/High findings as graph blockers. Separate pre-existing issues and optional suggestions.
8. Return a verdict and `code-review` plus `security-review` evidence summaries. Say whether each pass was independent (a fresh subagent context) or a self-review, and record it with `task-contract.mjs review --scope diff --kind independent|self`. Reviewer findings are evidence to assess: fix substantiated Critical/High issues and re-run the affected checks; a review does not replace runnable checks.

If no blocking findings exist, say so explicitly without inventing issues.
