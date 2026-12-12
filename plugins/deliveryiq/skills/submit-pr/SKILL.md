---
name: submit-pr
description: Prepare, push, and create or update a GitHub pull request only after DeliveryIQ quality gates pass, with safe Git handling, evidence-rich PR content, and explicit confirmation.
argument-hint: "[base-branch] [--draft]"
disable-model-invocation: true
model: sonnet
effort: high
---

# Submit a verified pull request

Submit `$ARGUMENTS` under [Git safety](../../references/git-safety.md), the [repository adapter](../../references/repository-adapter.md), and the configured provider's workflow: [GitHub](../../references/github-mcp.md) by default, or [Azure DevOps](../../references/azure-devops-mcp.md) when `provider.workItems` is `azure-devops`. Scripts are in `${CLAUDE_SKILL_DIR}/../../scripts/`. Do the steps directly with deterministic commands; use a routed `submit-pr` project agent when one is configured, and `deliveryiq:pr-engineer` only when the session cannot reach the provider itself.

1. Require a submit-ready state: `graph-state.mjs status --compact`; refuse if `test`, `verify` or `review` has not passed.
2. Inspect status, branch, upstream, base, commits, the complete diff, generated files and possible secrets. Preserve unrelated changes and stage only task files.
3. Final gate, once on the final head: `verification-registry.mjs run --required --final`, then `gate --stage final`. Fresh evidence is reused, not re-run; never re-run checks by hand.
4. Draft a conventional commit message and the PR body: linked issue and outcome, change summary and decisions, acceptance-criteria evidence, exact checks and results (only checks that ran), security, data, migration and compatibility impact, rollout, rollback and risks. For a batch, start from `batch-state.mjs pr-body <batch>` and keep its `Not included` section.
5. Authorization: in the default `autonomous` permission mode, commit, branch push and PR need no confirmation: proceed. In `supervised` or `strict` mode proceed under a grant or standing authorization covering `local-commit`, `branch-push` and `pr-open`; otherwise show branch, files, message, remote target and PR draft and obtain explicit confirmation once.
6. Commit only related files, push without force, then create or update the PR (draft when a migration or follow-up validation remains), set labels and status. Read the PR back and verify base, head, title, body and linked issue. Record `pull-request` evidence; for a batch, `batch-state.mjs delivered <batch> --pr <url> --head <sha>`.
7. Inside a `deliver` run, continue with `monitor-pipeline` (skipped when there is no CI or adapter `ci.monitor` is `"off"`; otherwise polled for at most `ci.monitorTimeoutMinutes`, then paused), `resolve-review-comments` and `update-work-item`.

Never merge, approve your own PR, bypass checks, dismiss reviews, or delete branches. `pr-merge` always needs the user's approval for that occurrence.
