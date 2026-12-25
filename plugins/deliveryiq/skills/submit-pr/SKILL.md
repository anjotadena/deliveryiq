---
name: submit-pr
description: Prepare, push, and create or update a GitHub pull request only after DeliveryIQ quality gates pass, with safe Git handling, evidence-rich PR content, and explicit confirmation. With --prepare, package the contribution locally and publish nothing.
argument-hint: "[base-branch] [--draft] [--prepare] [issue]"
disable-model-invocation: true
model: sonnet
effort: high
deliveryiq-skill: 1
aliases: pr-prepare, prepare-pr, contribution-package
triggers: submit the PR, open a pull request, prepare a PR, write the PR description, package the contribution
inputs: base branch (optional), linked issue (optional), --prepare for a local package only
prerequisites: test and review completed, or their gaps stated for --prepare
outputs: focused diff summary, commits where authorized, PR title and body, issue linkage, validation summary with exact checks; without --prepare the pushed branch and the PR read back
capabilities: read, git-local, git-push, tracker-write
verification: the PR body lists only checks that were executed; the PR is read back after it is opened or updated
stop-when: --prepare package written locally; PR opened or updated and read back; a gate fails or authorization is missing
follow-ups: review
---

# Submit a verified pull request

Submit `$ARGUMENTS` under [Git safety](../../references/git-safety.md), the [repository adapter](../../references/repository-adapter.md), and the configured provider's workflow: [GitHub](../../references/github-mcp.md) by default, or [Azure DevOps](../../references/azure-devops-mcp.md) when `provider.workItems` is `azure-devops`. Scripts are in `${CLAUDE_SKILL_DIR}/../../scripts/`. These steps are the one PR definition; `deliver` runs steps 2 to 6 inline. Do the steps directly with deterministic commands; use a routed `submit-pr` project agent when one is configured, and `deliveryiq:pr-engineer` only when the session cannot reach the provider itself.

**`--prepare`** (formerly `pr-prepare`): in step 1 state the missing gates instead of refusing, run steps 2 to 4, commit only if the user authorized commits, and stop before step 5. Never push or open a PR in this mode; publishing is a later `submit-pr` run with authorization naming the action and target.

1. Require a submit-ready state: `graph-state.mjs status --compact`; refuse if `test`, `verify` or `review` has not passed.
2. Inspect status, branch, upstream, base, commits, the complete diff, generated files and possible secrets. Preserve unrelated changes and stage only task files.
3. Final gate, once on the final head: `verification-registry.mjs run --required --final`, then `gate --stage final`. Fresh evidence is reused, not re-run; never re-run checks by hand.
4. Draft a conventional commit message and the PR body: linked issue and outcome, change summary and decisions, acceptance-criteria evidence, exact checks and results (only checks that ran), security, data, migration and compatibility impact, rollout, rollback and risks. For a batch, start from `batch-state.mjs pr-body <batch>` and keep its `Not included` section.
5. Authorization: in the default `autonomous` permission mode, commit, branch push and PR need no confirmation: proceed. In `supervised` or `strict` mode proceed under a grant or standing authorization covering `local-commit`, `branch-push` and `pr-open`; otherwise show branch, files, message, remote target and PR draft and obtain explicit confirmation once.
6. Commit only related files, push without force, then create or update the PR (draft when a migration or follow-up validation remains), set labels and status. Read the PR back and verify base, head, title, body and linked issue. Record `pull-request` evidence; for a batch, `batch-state.mjs delivered <batch> --pr <url> --head <sha>`.
7. Inside a `deliver` run, continue with `monitor-pipeline` (skipped when there is no CI or adapter `ci.monitor` is `"off"`; otherwise the provider's checks watch, for GitHub `gh pr checks <pr> --watch --required`, runs in the background for at most `ci.monitorTimeoutMinutes`, then the run pauses), `resolve-review-comments` and `update-work-item`.

Never merge, approve your own PR, bypass checks, dismiss reviews, or delete branches. `pr-merge` always needs the user's approval for that occurrence.
