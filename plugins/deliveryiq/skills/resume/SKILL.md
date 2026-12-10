---
name: resume
description: Resume or inspect a paused DeliveryIQ workflow from durable graph state and event history without repeating completed nodes or discarding user changes.
argument-hint: "[--inspect-only]"
disable-model-invocation: true
model: sonnet
effort: medium
---

# Resume durable workflow state

1. Read `.claude/deliveryiq/state.json` and the relevant tail of `.claude/deliveryiq/events.jsonl`; never edit either manually.
2. Inspect current Git status, branch, diff, and whether recorded artifact/commit paths still exist. When `.claude/deliveryiq/checkpoint.json` exists, run `node "${CLAUDE_SKILL_DIR}/../../scripts/task-checkpoint.mjs" resume --brief`: it restores the original objective, user corrections, accepted decisions and exact next action, lists stale evidence and assumptions to revalidate, and names superseded assumptions that must not be treated as current.
   When `.claude/deliveryiq/batch/state.json` exists, run `node "${CLAUDE_SKILL_DIR}/../../scripts/batch-state.mjs" status`, then `next`. It knows which tasks are finished, with their commits; never redo one.
3. Summarize the goal, current node, completed evidence, attempts/budgets, blocker, and repository divergence since the last event.
4. If `$ARGUMENTS` contains `--inspect-only`, stop after the summary.
5. If state is blocked and the blocker is resolved, run `node "${CLAUDE_SKILL_DIR}/../../scripts/graph-state.mjs" resume`.
6. Revalidate stale evidence when code, dependencies, configuration, environment, or base branch changed. Do not blindly reuse prior pass claims.
7. For an active batch plan, run `batch-state.mjs release <assignment>` for each assignment shown as running whose agent is not alive in this session: its commits and uncommitted files stay, and the next agent continues them. Then follow [batch delivery](../../references/batch-delivery.md) from `next`. If a delivered pull request has merged since, run `git fetch` and `batch-state.mjs landed <batch>`; finish the remaining graph nodes and `task-contract.mjs complete` before expecting its worktree to go.
8. Run `node "${CLAUDE_SKILL_DIR}/../../scripts/worktree.mjs" sweep` to free worktrees whose work has landed, and mention what it kept.
9. Continue from the current node under [graph contract](../../references/graph-contract.md). Do not repeat passed nodes unless their evidence became stale.

If state and repository conflict materially, route to re-analysis or replan rather than guessing.
