---
name: status
description: Show the current DeliveryIQ delivery state in one screen: active task and risk, graph node, verification evidence freshness, profile staleness, effective integration mode, and pending migration. Read-only.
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
5. `node "${CLAUDE_SKILL_DIR}/../../scripts/repo-profile.mjs" status --root .` for stale profile sections (a non-zero exit means something is stale; `/deliveryiq:sync` refreshes only that).
6. `node "${CLAUDE_SKILL_DIR}/../../scripts/claude-config.mjs" authority --root .` for the effective integration mode and scopes.
7. `node "${CLAUDE_SKILL_DIR}/../../scripts/domain-intel.mjs" status --root .` for domains with their action (REUSE, CREATE, INVESTIGATE...), managed experts, and consultation, duplicate and BLOCKED counts. Show one line per non-INVESTIGATE domain.
8. `node "${CLAUDE_SKILL_DIR}/../../scripts/migrate.mjs" status --root .` only when `.claude/asterweave*` exists.

End with the single most useful next command, for example `/deliveryiq:resume`, `/deliveryiq:sync`, or `/deliveryiq:deliver`.
