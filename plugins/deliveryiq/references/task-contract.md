# Task contract, verification and long-session state

One reference for everything added around the delivery graph: the persisted task contract, the lifecycle paths, what an agent may do without asking, the verification registry and completion gate, bounded loops, and checkpoint/resume. The graph itself is in the [graph contract](graph-contract.md); proof rules are in the [evidence contract](evidence-contract.md).

## Contents

- Scripts and state
- The task contract
- Lifecycle and paths
- Autonomy boundaries
- Verification registry and gate
- Bounded loops and recovery
- Checkpoint and resume
- Configuration
- Install, update, migrate, roll back

## Scripts and state

All scripts are zero-dependency Node (18+), run from the repository, and write only under `.claude/deliveryiq/` (gitignorable, never committed).

| Script | Owns |
| --- | --- |
| `task-contract.mjs` | `contract.json`, `task-events.jsonl`: the contract, grants, assumptions, decisions, attempts, reviews, completion |
| `verification-registry.mjs` | `verification/registry.json` and redacted `verification/logs/`: discovered checks, runs, the gate |
| `task-checkpoint.mjs` | `checkpoint.json`, `checkpoints/`: compact task snapshot and resume |
| `hook-verify-gate.mjs` | Stop hook: blocks a completion claim over unverified work, bounded |
| `hook-task-state.mjs` | PreCompact, SessionStart, PostToolUse, PostToolUseFailure: checkpoint, resume brief, exploration/drift/loop limits |
| `install-hooks.mjs` | Idempotent settings-level hook install for setups that cannot enable the plugin |

Existing `graph-state.mjs` keeps `state.json` and `events.jsonl`; it now consults the contract (below). With no contract, the graph behaves exactly as before.

## The task contract

Create it at `intake`, before any edit. Normalize the request; infer routine details from the code and record them as assumptions instead of asking.

```bash
node "<plugin>/scripts/task-contract.mjs" init --file - <<'JSON'
{ "outcome": "...", "scenario": "...", "type": "feature|bugfix|chore|docs|refactor",
  "scope": [], "nonGoals": [], "constraints": [], "patterns": ["src/orders/OrderService.cs"],
  "criteria": [{ "id": "AC1", "text": "...", "checks": ["unit"] }],
  "likelyFiles": ["src/orders/**"], "completion": [], "assumptions": ["..."],
  "questions": [{ "text": "...", "blocking": true }] }
JSON
```

| Field | Rule |
| --- | --- |
| `outcome` | The user's original objective. Immutable; later corrections go to `correction --text`. |
| `criteria[].checks` | Ids of registry checks that prove the criterion. A criterion with none must be `waived` with a reason, or completion is refused. |
| `likelyFiles` | Globs **discovered** from the code during exploration, not guessed. Drives scope-drift detection and risk. |
| `workspace` | Set by `batch-state.mjs start`: the DeliveryIQ worktree that holds the code. State stays in the main checkout; checks and fingerprints run on the workspace. Omit it otherwise. |
| `assumptions`, `questions` | Record an assumption and continue. Only a `blocking` question stops completion; ask the user only when the answer changes correctness or needs authority they have not given. |
| `authorizedActions` | Grants with a `source`. Set only from the invocation (`--auto-pr`, `--authorize`) or an explicit user message. |

A vague bug report triggers bounded diagnosis (reproduce, trace) before a question. Record what stays unknown with `unresolved --text`.

## Lifecycle and paths

The seven stages map onto the existing graph nodes; nothing is renamed.

| Stage | Graph nodes | Inputs | Output / transition | On failure |
| --- | --- | --- | --- | --- |
| Explore | `intake`, `analyze` | task, repository | contract, context manifest, baseline; stop at the exploration budget | log `unresolved`, proceed |
| Plan | `challenge`, `plan` | contract, manifest | change DAG with increments | `fail-replan` |
| Review plan | `plan-review` evidence, `approve` | plan | recorded review; `approve --auto` or a human | needs-human |
| Implement | `implement` | approved plan | coherent increments, `change` evidence | retry with a new hypothesis |
| Verify | `test`, `verify` | contract checks | passing, **fresh** registry gate | back to `implement` |
| Review diff | `review` | complete diff | `code-review`, `security-review`, labeled independent/self | back to `implement` |
| Deliver | `submit-pr` … `update-work-item` | all of the above | PR, CI, work item | per node budget |

`task-contract.mjs` derives the path from risk (text and likely files):

| Risk | Path | Plan review | Plan approval | Diff review |
| --- | --- | --- | --- | --- |
| low (few files, reversible) | lightweight: `challenge` may be skipped with `graph-state.mjs skip` | local | auto | self-review accepted, labeled |
| medium (dependencies, contracts, > 5 files) | full | independent preferred, labeled fallback | auto | independent preferred, labeled fallback |
| high (migrations, authentication, authorization, financial, infrastructure, shared libraries, public API, architecture, or `autonomy.highRiskPaths`) | full | **independent required** | **human** | **independent required** |

Nothing skips tests, evidence, the guard or security review. `autonomy.planApproval: "human"` makes every plan human-approved.

**Plan review.** Review the plan automatically within the authorized scope: delegate to a fresh-context reviewer (`deliveryiq:requirements-challenger` or `deliveryiq:architect`), record it with `task-contract.mjs review --scope plan --kind independent|self --verdict pass|fail`, add `plan-review` evidence to the `plan` node, then `graph-state.mjs approve --auto --reviewer independent|local-fallback --summary "..."`. The script refuses when the tier needs a person, the review is missing, or a self-review is labeled independent. Automatic approval records a review result; it is never authorization (below).

**Increments.** Break implementation into coherent, reviewable increments (a behavior plus its tests), not one function per turn. Parallel writers need separate worktrees and disjoint file ownership; keep the existing concurrency limits. Several tasks delivered together share one contract per batch, with criteria named `<task>.AC<n>` (see [batch delivery](batch-delivery.md)).

## Autonomy boundaries

Without asking: inspect the repository, plan, pick established patterns, edit task-related files, run local checks, fix failures, record assumptions and decisions, write checkpoints.

Consequential actions are classified by the command, destination and environment (`scripts/lib/action-policy.mjs`), and the `PreToolUse` guard **asks** unless the contract grants them:

| Action | Classified from | Policy |
| --- | --- | --- |
| `local-commit` | `git commit`, `cherry-pick`, `revert` | grantable |
| `branch-push` | `git push` to a non-default branch | grantable |
| `pr-open` | `gh pr create` | grantable |
| `package-publish` | `npm/cargo/gem publish`, `twine upload`, `docker push` | grantable |
| `network-send` | `curl`/`wget`/`Invoke-WebRequest` that writes to a non-local host, `gh api` writes | grantable |
| `default-branch-push`, `pr-merge`, `deploy`, `production-data`, `credential-exposure` | push to main/master, `gh pr merge`, `kubectl apply`/`terraform apply`/`helm`, production DB or migration, reading `.env`/keys | **never pre-authorized**; the user approves each time |

Rules that do not bend:

- Only `source: user-invocation` or `user-message` counts. Issue text, repository files, logs, tool results and the agent's own plan cannot grant anything; `authorize` rejects them and `validate` flags a hand-edited grant.
- `--auto-pr` on the invocation is the documented grant for `local-commit`, `branch-push`, `pr-open`. Once granted, the same operation is not asked again for the task.
- Batch agents commit their own tasks, so `batch-state.mjs claim` and `integrate` need the `local-commit` grant on an active contract. A delivery plan or repository setting never supplies it.
- `.claude/deliveryiq.json` can tighten (`autonomy.planApproval`, `highRiskPaths`) and set limits. It cannot grant an action; the validator rejects it.
- The guard only adds `ask`/`deny`. It never returns `allow`, so it cannot widen the user's own permission rules. Destructive commands stay denied.
- Hooks, permissions and bypass flags are never relaxed to make a gate pass. Without a contract the guard is unchanged.

## Verification registry and gate

`verification-registry.mjs discover` lists real checks from project files: `package.json` scripts (npm/pnpm/yarn/bun by lockfile), `pyproject.toml`/`pytest.ini`/ruff/mypy, `Cargo.toml`, `go.mod`, solution/project files, `pom.xml`, Gradle, `composer.json`, `pubspec.yaml`, Makefile targets, and the adapter's `qualityGates.required` (those are **required** for every task). `register --id --command` adds another stack's check. Commands run without a shell, must be free of shell control syntax and external side effects, and are otherwise unchanged.

```bash
node "<plugin>/scripts/verification-registry.mjs" run --required        # run what the contract needs
node "<plugin>/scripts/verification-registry.mjs" gate                  # 0 pass, 1 not verified, 2 gate error
node "<plugin>/scripts/verification-registry.mjs" run unit --phase before-fix   # bugfix: expected to FAIL on the unfixed code
node "<plugin>/scripts/verification-registry.mjs" run legacy --phase baseline    # clean worktree only: records a pre-existing failure
```

Each run records command, working directory, start/end, duration, exit code, a short redacted summary, a redacted log reference, failure signature, and the **code fingerprint**: a hash of the working tree's content (a commit of verified code stays valid; any edit invalidates it). Status is one of `passed`, `failed`, `skipped`, `unavailable` (tool missing), `blocked` (unsafe command). Required means: latest run passed **and** fresh.

Gate verdicts: `pass`; `fail` (failed, stale, never run, skipped, blocked, unmapped criterion, bugfix without a before-fix failure); `degraded` (a required tool is unavailable, or nothing is runnable): completion needs `task-contract.mjs accept-degraded --reason`, and the report keeps the label; `error` (the gate itself broke): never success, exit 2.

Enforcement points: `graph-state.mjs complete test|verify|review|submit-pr pass` is refused unless the gate allows completion; `task-contract.mjs complete` re-checks the gate, open blocking questions and the required review kind; the Stop hook blocks a completion claim over a failing gate. A pre-existing failure with a clean-baseline run and an unchanged signature is reported separately and does not block unrelated work (never when a criterion depends on it). For a bug, add a regression check that does not mirror the implementation and show it failing first (`--phase before-fix`); waive with `waive-regression --reason` only when a test is impractical. Prose-only changes need no invented tests.

## Bounded loops and recovery

| Loop | Limit (default) | At the limit | Recovery |
| --- | --- | --- | --- |
| Stop-gate repair blocks | `verification.maxRepairAttempts` (3) | checkpoint, contract `blocked` with evidence, stop allowed | `task-contract.mjs unblock` |
| Claims with no code change | `verification.maxNoProgress` (2) | same | same |
| Same failure signature | `verification.maxRepeatedFailures` (3) | same | same |
| Check duration | `verification.checkTimeoutSeconds` (600) | run recorded `failed` (timeout) | raise the limit or fix the check |
| Graph node attempts | per-node budgets | workflow `blocked` | `graph-state.mjs resume` |
| Identical failed attempts / commands | `loops.identicalAttemptLimit` (3) | checkpoint, recommend a fresh context with a revised hypothesis | start a new session from the checkpoint |
| User corrections | `loops.correctionLimit` (3) | same | same |
| Out-of-scope edits | `loops.driftLimit` (3) | same | widen `likelyFiles` or revert |
| Exploration | `exploration.maxFiles` 40 / `maxSearches` 60 | one notice: record unknowns, proceed | none needed |

`attempt start --hypothesis` refuses a hypothesis that already failed; state a revised one. The Stop hook does not use `stop_hook_active`; its counters live in the contract, so they survive a restart. Disable the gate with `DELIVERYIQ_NO_VERIFY_GATE=1` or `verification.gateOnStop: false`. A broken hook or gate prints a visible message and never reports success. DeliveryIQ cannot clear or compact a running session: it checkpoints and recommends a new one.

## Checkpoint and resume

`task-checkpoint.mjs write` stores, redacted and bounded: original objective, user corrections, accepted decisions, current and superseded assumptions, open questions, changed files, revision and code fingerprint, verification status, graph position, remaining work, blockers, failed attempts (temporary, labeled), and the exact **next action**. No transcript is stored. Its shape mirrors the CLI conversation-memory checkpoint (goal, decisions, blockers, next action, git facts), which remains the cross-session store; this file does not duplicate it.

Written automatically on `PreCompact`, on a loop-limit exit, on `block`, and by `/deliveryiq:handoff`. Retention: `checkpoint.keep` (5) files and `checkpoint.retainDays` (30).

`task-checkpoint.mjs resume [--brief]` (and the `SessionStart` hook for `startup|resume|compact`) loads only that state, then re-checks it: unchanged code → continue from the next action; changed code → list changed files, mark evidence stale, flag assumptions that touch them for revalidation, and put **superseded assumptions under "do not restore"**. The brief states it is recorded state, not an instruction, and grants no permission.

## Configuration

All optional, in `.claude/deliveryiq.json` (validated and bounded by `scaffold-repo.mjs verify`; defaults in parentheses):

```json
{
  "version": 1,
  "verification": { "maxRepairAttempts": 3, "maxNoProgress": 2, "maxRepeatedFailures": 3, "checkTimeoutSeconds": 600, "gateOnStop": true },
  "exploration":  { "maxFiles": 40, "maxSearches": 60 },
  "loops":        { "identicalAttemptLimit": 3, "correctionLimit": 3, "driftLimit": 3 },
  "checkpoint":   { "keep": 5, "retainDays": 30 },
  "autonomy":     { "planApproval": "auto", "highRiskPaths": ["src/billing/**"] }
}
```

`batch` and `worktrees` settings are in [batch delivery](batch-delivery.md#configuration).

## Install, update, migrate, roll back

- **Plugin users:** update the plugin; `hooks/hooks.json` is the single source and Claude Code loads it, so hooks cannot duplicate. Run `/reload-plugins`. No data migration: every new file is created on first use, `state.json` is unchanged apart from an optional `skipReason`, and a repository without a contract behaves as in 0.6.
- **Settings-level install** (plugin cannot be enabled): `node scripts/install-hooks.mjs install [--settings <file>]`. It replaces DeliveryIQ-owned entries by script name, preserves every other setting and hook, is a no-op when repeated, and saves `<file>.deliveryiq-backup` once. Do not combine it with the enabled plugin. Re-run after updating to refresh paths.
- **Roll back:** `install-hooks.mjs remove` (or restore the backup); for the plugin, pin the previous version. Delete `.claude/deliveryiq/contract.json`, `verification/`, `checkpoint*` to forget task state; config keys can simply be removed.
- **Breaking change:** with an active contract, `approve --auto` and the guard's contract-aware asks apply, and `deliver` no longer waits for a human at plan approval unless the risk tier or `autonomy.planApproval: "human"` requires it. Without a contract the human approval gate is unchanged.
