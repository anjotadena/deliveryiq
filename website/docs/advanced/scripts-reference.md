---
sidebar_position: 3
title: Plugin scripts reference
description: Every Node.js script in the DeliveryIQ plugin, what it owns, and its commands.
---

# Plugin scripts reference

The skills and hooks call these scripts for you; you rarely run one by hand. They are useful when you want to inspect state, recover from a blocked workflow, or debug a hook. Each one is zero-dependency ESM for Node 18+, runs on Windows, macOS and Linux, uses no shell strings and makes no network calls (the Azure DevOps launcher is the one exception, and only starts the official server you configured).

Run a script as `node "<plugin>/scripts/<name>.mjs" <command> [options]`, where `<plugin>` is the installed plugin directory. Most commands take `--root <repository>` and default to the current directory. Workflow state is written only by these scripts, under `.claude/deliveryiq/`.

## Delivery workflow

| Script | Owns | Commands |
| --- | --- | --- |
| `graph-state.mjs` | The delivery graph: `state.json` and the `events.jsonl` ledger. See [Workflow state](/architecture/workflow-state). | `init`, `enter`, `evidence`, `complete`, `step <node> --evidence <kind>=<summary>` (enter, evidence and complete in one call; the node is timed from the previous graph event), `skip`, `approve`, `pause`, `resume [--reset-attempts <node> --reason]`, `status`, `validate`. A change prints a one-line receipt; `--full` prints the whole state |
| `task-contract.mjs` | The task contract: goal, risk, criteria, assumptions, decisions, authorization, loop counters. See [Task contract and verification](/advanced/task-contract-and-verification). | `init`, `show`, `update`, `phase`, `assume`, `decide`, `question`, `unresolved`, `correction`, `attempt`, `loops`, `authorize`, `standing grant\|show\|revoke`, `reassess`, `review`, `block`, `unblock`, `accept-degraded`, `waive-regression`, `complete`, `abandon`, `report`, `validate` |
| `verification-registry.mjs` | The repository's real checks and each result, bound to the code it verified. `gate` exits 0 when the task may claim completion, 1 when it is not verified, 2 on a gate error. | `discover`, `register`, `affected`, `run [--required [--final\|--all]]`, `skip`, `status`, `gate [--stage per-head\|final]` |
| `heavy-job.mjs` | The machine-wide [heavy-job lock](/concepts/delivery-profiles#heavy-job-lock) for builds and tests: atomic, stale-lock recovery, bounded wait, re-entrant. | `run [--label] [--wait] -- <command>`, `status` |
| `delivery-events.mjs` | Waits, without model turns, for a meaningful delivery event and prints it. Used instead of a progress poll. | `wait [--timeout <s>]`, `since` |
| `delivery-metrics.mjs` | Elapsed and active time, node durations, human-wait minutes, checks run versus reused, retries, review rounds and hook timing (`DELIVERYIQ_HOOK_TIMING=1`), each labeled measured, estimated or unavailable. | `report [--json]` |
| `task-checkpoint.mjs` | Compact, redacted task checkpoints (no transcript) and the revalidated resume brief. | `write`, `show`, `resume`, `prune` |
| `handoff-state.mjs` | [`/deliveryiq:handoff`](/commands/handoff): repository fingerprint, redaction, per-task handoff files and staleness verdicts. | `snapshot`, `write`, `attach`, `status`, `resume-check`, `list`, `redact`, `sanitize-db` |
| `completion-state.mjs` | [`/deliveryiq:complete-project`](/commands/complete-project) runs: modules, dependency graph, waves, workers, locks. | `init`, `find-active`, `list`, `status`, `phase`, `approve`, `pause`, `resume`, `complete-run`, `abort` |
| `batch-state.mjs` | [Delivery plans](/usage/batch-delivery) of several tasks: batches, assignments, briefs, handoffs, integration, the pull-request draft and metrics. | `plan`, `next`, `start`, `claim`, `finish`, `release`, `integrate`, `defer`, `retry`, `partial`, `review-plan`, `pr-body`, `delivered`, `landed`, `status`, `metrics`, `abort` |
| `worktree.mjs` | Worktrees. `sweep` removes only those DeliveryIQ created and whose work has landed, never with force. `audit` classifies any worktree and changes nothing. `remove` refuses one with uncommitted changes unless `--force`. | `list`, `remove <path> [--force]`, `status [--sizes]`, `sweep [--dry-run]`, `trim <path>`, `deps <path> [--record]`, `audit [--folder <dir>] [--sizes]` |

## Repository understanding and configuration

| Script | Owns | Commands |
| --- | --- | --- |
| `repo-profile.mjs` | The incremental repository profile (`profile.json`, gitignored). Each section carries a fingerprint of its inputs; a refresh recomputes only what changed. | `refresh [--force]`, `status`, `show` |
| `detect-stack.mjs` | Stack detection from repository evidence (manifests, solution files, CI). | `detect-stack.mjs [root]` |
| `claude-config.mjs` | Inventory and audit of the repository's `.claude` configuration, [capability resolution](/repositories/integration-modes), and the two-source authorization check. Read-only except `grant`, which records your own grant in gitignored local state. | `inventory`, `audit [--summary]`, `resolve <capability>`, `authority`, `grant`, `authorize` |
| `scaffold-repo.mjs` | [`/deliveryiq:init`](/commands/init) scaffolds: the inventory, a reviewable plan, approval-digest-checked apply, drift verification and stage routing. Also validates `.claude/deliveryiq.json`. | `inventory`, `plan <blueprint>`, `apply <blueprint> --approval <digest>`, `verify`, `route <stage>` |
| `domain-intel.mjs` | [Domain intelligence](/repositories/domain-intelligence): discovery, expert assessment, task routing, consultation briefs, managed expert provisioning and retirement, and consultation records. | `discover`, `assess`, `route`, `brief`, `provision <domain>`, `retire <domain>`, `record`, `status` |
| `doc-intel.mjs` | [Documentation](/commands/doc-coauthoring): request classification and review budget, change impact, and document checks (broken links, secrets, personal data, unfinished sections, unclosed code fences, diagrams, unverified references). `check` exits 1 on errors. | `classify`, `impact`, `check <file>`, `docs` |
| `migrate.mjs` | Moving a repository from the Asterweave layout. Reviewable, idempotent and reversible. See [Migrating from Asterweave](/getting-started/migrating-from-asterweave). | `plan`, `apply [--include-active]`, `rollback [--force]`, `status` |

## Hooks

These run from the plugin's `hooks/hooks.json`. Each is bounded, and a failure is reported rather than hidden. See [Hooks](/hooks/overview).

| Script | Event | What it does |
| --- | --- | --- |
| `hook-guard.mjs` | `PreToolUse` (Bash, PowerShell) | Blocks a known set of destructive shell commands. |
| `completion-guard.mjs` | `PreToolUse` (Edit, Write, NotebookEdit) | Keeps a `complete-project` worker, or batch agents working side by side, inside their write boundary. Inactive in a normal session. |
| `hook-task-state.mjs` | `PostToolUse`, `PostToolUseFailure`, `PreCompact`, `SessionStart` | Exploration budget and scope drift, repeated identical failures, a checkpoint before compaction, and the resume brief at session start. Does nothing when no task contract exists. |
| `hook-stop-gate.mjs` | `Stop` | Keeps an active `deliver` (including a batch) or `complete-project` run moving instead of waiting for "continue". |
| `hook-verify-gate.mjs` | `Stop` | The completion gate: blocks a "done" claim over failing, stale or missing checks, within its repair limits. |
| `hook-handoff-reminder.mjs` | `Stop` | Suggests a handoff past a configured context size. Inert unless you set a threshold. |
| `install-hooks.mjs` | — | Installs the same hooks into a settings file for environments where the plugin cannot be enabled. Commands: `install`, `remove`, `status`, each with `--dry-run` where it writes. |

## Plugin maintenance

| Script | What it does |
| --- | --- |
| `validate-plugin.mjs` | Validates the manifest, skills, agents, hooks, links and scans every file for token-shaped strings. Run by `npm run validate`. |
| `run-tests.mjs` | Runs `tests/*.test.mjs` with `node --test`. Run by `npm test`. |
| `ado-mcp.mjs` | Launches the optional Azure DevOps MCP server. When `ado_organization` is unset it answers the MCP handshake itself with no tools, so sessions that never use Azure DevOps see no failed connection. |

## Related

[Workflow state](/architecture/workflow-state), [Task contract and verification](/advanced/task-contract-and-verification), [Hooks](/hooks/overview), [Contributing: development](/contributing/development).
