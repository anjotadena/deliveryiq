---
name: status
description: Show the current DeliveryIQ delivery state in one screen: active task and risk, graph node, delivery batches and their worktrees, verification evidence freshness, profile staleness, effective integration mode, and pending migration. Read-only.
argument-hint: ""
disable-model-invocation: true
model: haiku
effort: low
---

# DeliveryIQ status

Read-only. Run each command that applies, skip silently those with no state, and summarize in a few lines; do not paste raw JSON.

1. `git status --short --branch` for branch and uncommitted work.
2. `node "${CLAUDE_SKILL_DIR}/../../scripts/graph-state.mjs" status` for the delivery graph: current node, blocker, attempts.
3. `node "${CLAUDE_SKILL_DIR}/../../scripts/task-contract.mjs" show` for outcome, risk tier, lifecycle path and open assumptions.
4. `node "${CLAUDE_SKILL_DIR}/../../scripts/verification-registry.mjs" status` for each required check: passed, failed or stale, and whether it is stale because its inputs changed.
4a. `node "${CLAUDE_SKILL_DIR}/../../scripts/batch-state.mjs" status` when `.claude/deliveryiq/batch/state.json` exists: one line per batch (tasks done, running, blocked; pull request), plus blocked and deferred tasks with their reason. Add `metrics` only when the user asks about time or tokens, and keep its measured, estimated and unavailable labels.
4b. `node "${CLAUDE_SKILL_DIR}/../../scripts/worktree.mjs" status` when `.claude/deliveryiq/worktrees.json` exists: registered workspaces, free disk and its level.
5. `node "${CLAUDE_SKILL_DIR}/../../scripts/repo-profile.mjs" status --root .` for stale profile sections (a non-zero exit means something is stale; `/deliveryiq:sync` refreshes only that).
6. `node "${CLAUDE_SKILL_DIR}/../../scripts/claude-config.mjs" authority --root .` for the effective integration mode and scopes.
7. `node "${CLAUDE_SKILL_DIR}/../../scripts/domain-intel.mjs" status --root .` for domains with their action (REUSE, CREATE, INVESTIGATE...), managed experts, and consultation, duplicate and BLOCKED counts. Show one line per non-INVESTIGATE domain.
8. `node "${CLAUDE_SKILL_DIR}/../../scripts/migrate.mjs" status --root .` only when `.claude/asterweave*` exists.

End with the single most useful next command, for example `/deliveryiq:resume`, `/deliveryiq:sync`, or `/deliveryiq:deliver`.
