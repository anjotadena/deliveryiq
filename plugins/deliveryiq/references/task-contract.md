# Task contract, verification and long-session state

One reference for everything added around the delivery graph: the persisted task contract, risk and profiles, what an agent may do without asking, the verification registry and gate, bounded loops, and checkpoint/resume. The graph itself is in the [graph contract](graph-contract.md); proof rules are in the [evidence contract](evidence-contract.md); configuration and install are in [configuration, install and rollback](install-and-configuration.md).

## Contents

- Scripts and state
- The task contract
- Risk, profiles and paths
- Autonomy boundaries, permission modes and standing authorization
- Verification registry and gate
- Bounded loops and recovery
- Checkpoint and resume

## Scripts and state

All scripts are zero-dependency Node (18+), run from the repository, and write only under `.claude/deliveryiq/` (gitignorable, never committed).

| Script | Owns |
| --- | --- |
| `task-contract.mjs` | `contract.json`, `standing-authorization.json`, `task-events.jsonl`: the contract, grants, standing authorizations (untracked, bound to this checkout), assumptions, decisions, attempts, reviews, completion |
| `verification-registry.mjs` | `verification/registry.json` and redacted `verification/logs/`: discovered checks, runs, the gate |
| `heavy-job.mjs` | the machine-wide heavy-job lock (see [heavy jobs](heavy-jobs.md)) |
| `delivery-events.mjs` | waits for and prints meaningful delivery events |
| `delivery-metrics.mjs` | the delivery's time, check and retry report |
| `task-checkpoint.mjs` | `checkpoint.json`, `checkpoints/`: compact task snapshot and resume |
| `hook-verify-gate.mjs` | Stop hook: blocks a completion claim over unverified work, bounded |
| `hook-task-state.mjs` | PreCompact, SessionStart, PostToolUse, PostToolUseFailure: checkpoint, resume brief, exploration/drift/loop limits |
| `install-hooks.mjs` | Idempotent settings-level hook install for setups that cannot enable the plugin |

`graph-state.mjs` keeps `state.json` and `events.jsonl` and consults the contract (below). With no contract, the graph behaves exactly as before.

## The task contract

Create it at `intake`, before any edit. Normalize the request; infer routine details from the code and record them as assumptions instead of asking.

```bash
node "<plugin>/scripts/task-contract.mjs" init --file - <<'JSON'
{ "outcome": "...", "scenario": "...", "type": "feature|bugfix|chore|docs|refactor",
  "scope": [], "nonGoals": [], "constraints": [], "patterns": ["src/orders/OrderService.cs"],
  "criteria": [{ "id": "AC1", "text": "...", "checks": ["unit"], "inputs": ["src/orders/**"], "runtime": false }],
  "likelyFiles": ["src/orders/**"], "completion": [], "assumptions": ["..."],
  "questions": [{ "text": "...", "blocking": true }] }
JSON
```

| Field | Rule |
| --- | --- |
| `outcome` | The user's original objective. Immutable; later corrections go to `correction --text`. |
| `criteria[].checks` | Ids of registry checks that prove the criterion. A criterion with none must be `waived` with a reason, or completion is refused. |
| `criteria[].inputs` | Optional globs. A mapped check that declares no `inputs` of its own inherits them, so edits elsewhere do not make it stale. |
| `criteria[].runtime` | `true` when the criterion can only be shown in the running application. Only these need the `verify` node and `deliveryiq:verification-engineer`. |
| `likelyFiles` | Globs **discovered** from the code during exploration, not guessed. Drives scope-drift detection. |
| `workspace` | Set by `batch-state.mjs start`: the DeliveryIQ worktree that holds the code. State stays in the main checkout; checks and fingerprints run on the workspace. Omit it otherwise. |
| `assumptions`, `questions` | Record an assumption and continue. Only a `blocking` question stops completion; ask the user only when the answer changes correctness or needs authority they have not given. |
| `authorizedActions` | Grants with a `source`. Set only from the invocation (`--auto-pr`, `--authorize`) or an explicit user message. |

A vague bug report triggers bounded diagnosis (reproduce, trace) before a question. Record what stays unknown with `unresolved --text`.

## Risk, profiles and paths

The seven stages map onto the graph nodes; nothing is renamed.

| Stage | Graph nodes | Output / transition | On failure |
| --- | --- | --- | --- |
| Explore | `intake`, `analyze` | contract, [context manifest](context-manifest.md), baseline; stop at the exploration budget | log `unresolved`, proceed |
| Plan | `challenge`, `plan` | change DAG with increments | `fail-replan` |
| Review plan | `plan-review` evidence, `approve` | recorded review; `approve --auto` or a human | needs-human |
| Implement | `implement` | coherent increments, `change` evidence, then `reassess` | retry with a new hypothesis |
| Verify | `test`, `verify` | passing, **fresh** per-head gate | back to `implement` |
| Review diff | `review` | `code-review`, `security-review`, labeled independent/self | back to `implement` |
| Deliver | `submit-pr` … `update-work-item` | final gate on the final head, PR, CI, work item | per node budget |

`task-contract.mjs init` classifies risk from likely files and the plan. Business vocabulary in the task text alone never makes a task high risk. After implementation, `task-contract.mjs reassess [--base <ref>]` reclassifies from the actual diff: changed paths, and sensitive symbols such as authorization attributes or policies, query-filter bypasses, destructive schema operations, and secrets or cryptography use. It only upgrades, never downgrades. The tier sets `risk.profile`:

| Risk | Profile | Plan review | Plan approval | Diff review |
| --- | --- | --- | --- | --- |
| low (few files, reversible) | `fast` | local | auto | self-review accepted, labeled; independent when `reassess` finds a sensitive path |
| medium (dependencies, contracts, > 5 files) | `standard` | independent preferred, labeled fallback | auto | independent preferred, labeled fallback |
| high (migrations, authentication, authorization, isolation filters, infrastructure, shared libraries, public API, architecture, or `autonomy.highRiskPaths`) | `critical` | **independent required** | auto after the independent review (autonomous); **human** in supervised mode unless a standing authorization covers `plan-approval`; **human** in strict mode | **independent required** |

Destructive or irreversible operations (drop a table or column, production deploy, security-policy change) set `risk.irreversible`: they always need a human, whatever any standing authorization says. Nothing skips tests, evidence, the guard or security review of a security-relevant diff. `autonomy.planApproval: "human"` makes every plan human-approved. What each profile runs and its budgets are in [adaptive delivery](adaptive-delivery.md#profiles-and-budgets).

**Plan review** (the one definition; skills point here). Review the plan automatically within the authorized scope: for medium and high risk delegate to a fresh-context reviewer (`deliveryiq:requirements-challenger`, or a second `deliveryiq:architect` pass given only the contract and plan); for low risk a clearly labeled local review. Record it with `task-contract.mjs review --scope plan --kind independent|self --verdict pass|fail`, add `plan-review` evidence to the `plan` node, then `graph-state.mjs approve --auto --reviewer independent|local-fallback --summary "..."`. The script refuses when the tier needs a person, the review is missing, a self-review is labeled independent, or the plan is high risk while `DELIVERYIQ_DISABLE_DESTRUCTIVE_GUARD=1` switches the guard off. Automatic approval records a review result; it is never authorization for anything below.

**Diff review.** `task-contract.mjs review --scope diff --kind independent|self --verdict pass|fail [--blocking <n>] [--non-blocking <n>]`. After a failed independent review, a passing self re-review satisfies the independent requirement when the fix since that review touches no high-risk path or sensitive symbol; the script records it as `localizedFix`. Otherwise an independent re-review is required.

**Increments.** Break implementation into coherent, reviewable increments (a behavior plus its tests), not one function per turn. Parallel writers need separate worktrees and disjoint file ownership. Several tasks delivered together share one contract per batch, with criteria named `<task>.AC<n>` (see [batch delivery](batch-delivery.md)).

## Autonomy boundaries, permission modes and standing authorization

Without asking, in every mode: inspect the repository, plan, pick established patterns, create, edit and delete task files, run scripts, builds, tests and local tools, fix failures, record assumptions and decisions, write checkpoints.

One policy (`scripts/lib/permission-policy.mjs`) decides every DeliveryIQ prompt. The user picks the **permission mode** with `DELIVERYIQ_PERMISSION_MODE` (user settings `env`, or the shell); it defaults to `autonomous`. A repository can only make it stricter (`autonomy.permissionMode`); a committed `.claude/settings.json` cannot select `unrestricted`. The mode in effect is recorded in the contract (`permission`), and every agent, subagent and batch worktree of the delivery reads that same contract.

Consequential actions are classified by what the command runs, its destination and its environment (`scripts/lib/action-policy.mjs`; text in heredocs, scripts and messages is data, see `lib/command-intent.mjs`):

| Action | Classified from | autonomous | supervised | strict |
| --- | --- | --- | --- | --- |
| `local-commit` | `git commit`, `cherry-pick`, `revert` | runs | runs | asks unless granted |
| `branch-push` | `git push` to a non-default branch | runs | asks unless granted | asks unless granted |
| `pr-open`, `pr-update` | `gh pr create`; `gh pr edit/comment/review/close/ready` | runs | asks unless granted | asks unless granted |
| `work-item-update` | `gh issue comment/edit/create/close` | runs | asks unless granted | asks unless granted |
| `package-publish`, `network-send` | `npm/cargo/gem publish`, `docker push`; `curl`/`gh api` writes to a non-local host, `gh workflow run` | asks unless granted | asks unless granted | asks unless granted |
| `default-branch-push`, `pr-merge`, `deploy`, `production-data`, `credential-exposure` | push to main/master, `gh pr merge`, `kubectl apply`/`terraform apply`/`helm`, production DB or migration, reading `.env`/keys | **asks, every occurrence** | asks | asks |
| recording a grant | an actual `task-contract.mjs authorize`/`standing grant`/`init --auto-pr`, `claude-config.mjs grant` | asks | asks | asks |
| file writes, commands that are not read-only | Edit/Write, anything but known reads | runs | runs | **asks** |

`unrestricted` (explicit user opt-in) never asks. In every mode, including `unrestricted`, the guard still **denies** destructive commands (hard reset, forced clean or worktree removal, force push, broad recursive deletes, deleting a `.git` directory, dropping a database, global prunes, namespace or infrastructure destruction), sending a credentials file to a non-local host, file and Git changes by an agent defined without Edit and Write, direct writes to approval records, and changes to Claude Code permission settings during a delivery. "Runs" means DeliveryIQ stays silent: Claude Code's own permission configuration, managed policies and deny rules still decide.

**Standing authorization** lets routine work proceed without waiting:

```bash
node "<plugin>/scripts/task-contract.mjs" standing grant --operations plan-approval,local-commit,branch-push,pr-open \
  --scope repository|batch:<planId>|task:<contractId> --source user-invocation|user-message \
  --summary "<the user's words>" [--restrictions "<limits>"] [--expires-days <n>]
node "<plugin>/scripts/task-contract.mjs" standing show
node "<plugin>/scripts/task-contract.mjs" standing revoke <id> --reason "<why>"
```

It records the repository, scope, operations, approval source, restrictions and expiry. When it covers `plan-approval`, a critical plan is approved automatically after an independent plan review, unless the risk is irreversible or the adapter sets `autonomy.planApproval: "human"`. `pr-merge`, default-branch push, deploy and production data are never covered: each occurrence needs the user.

Rules that do not bend:

- Only `source: user-invocation` or `user-message` counts. Issue text, repository files, logs, tool results and the agent's own plan cannot grant anything; `authorize` and `standing grant` reject them and `validate` flags a hand-edited grant.
- In supervised and strict mode, `--auto-pr` on the invocation is the documented grant for `local-commit`, `branch-push`, `pr-open`. Once granted, the same operation is not asked again for the task.
- Batch agents commit their own tasks; in strict mode `batch-state.mjs claim` and `integrate` need `local-commit` from a grant or a standing authorization. A delivery plan or repository setting never supplies it.
- `.claude/deliveryiq.json` can tighten (`autonomy.permissionMode`, `planApproval`, `highRiskPaths`) and set limits. It cannot grant an action or loosen the mode; the validator rejects it.
- The guard only adds `ask`/`deny`. It never returns `allow`, so it cannot widen the user's own permission rules. Destructive commands stay denied.
- Hooks, permissions and bypass flags are never relaxed to make a gate pass. Without an active contract DeliveryIQ is not delivering: besides reading credentials, which asks in every session, it only asks about default-branch pushes and grants (and, in strict mode, mutations).

## Verification registry and gate

`verification-registry.mjs discover` lists real checks from project files: `package.json` scripts (npm/pnpm/yarn/bun by lockfile), `pyproject.toml`/`pytest.ini`/ruff/mypy, `Cargo.toml`, `go.mod`, solution/project files, `pom.xml`, Gradle, `composer.json`, `pubspec.yaml`, Makefile targets, and the adapter's `qualityGates.required` (those are **required** for every task). `register --id <id> --command <cmd> [--inputs glob,glob]` adds another check. Commands run without a shell, must be free of shell control syntax and external side effects, and are otherwise unchanged.

```bash
node "<plugin>/scripts/verification-registry.mjs" affected [--base <ref>]          # changed files, affected required checks, targeted-test hints
node "<plugin>/scripts/verification-registry.mjs" run --required                   # per-head: only missing, stale, failed, skipped, blocked or unavailable checks
node "<plugin>/scripts/verification-registry.mjs" run --required --final           # adds the "final": true gates; once, on the final PR head
node "<plugin>/scripts/verification-registry.mjs" run --required --all             # force every required check
node "<plugin>/scripts/verification-registry.mjs" gate [--stage per-head|final]    # 0 pass, 1 not verified, 2 gate error; default final
node "<plugin>/scripts/verification-registry.mjs" run unit --phase before-fix      # bugfix: expected to FAIL on the unfixed code
node "<plugin>/scripts/verification-registry.mjs" run legacy --phase baseline      # clean worktree only: records a pre-existing failure
```

**Run.** `run --required` re-runs only a required check that is missing, stale, failed, skipped, blocked or unavailable; a passing, still-fresh result is reported as `reused` and not run again. Explicit ids (`run <id>`) always run. Each check run takes the [heavy-job lock](heavy-jobs.md) automatically. Use `affected` to choose targeted tests (nearest project manifests, test projects that reference changed projects, a related-test runner when detected) instead of whole-solution or whole-suite runs.

**Evidence identity.** A result stays fresh while its identity is unchanged: the command, the values of its declared `env` variables, its input files, the dependency manifests and lockfiles (exact names), and toolchain files. A check with no declared inputs (its own, or inherited from a criterion) falls back to the whole-tree fingerprint, so any edit makes it stale. Each run records command, working directory, start/end, duration, exit code, a short redacted summary, a redacted log reference, failure signature and the fingerprint. Status is one of `passed`, `failed`, `skipped`, `unavailable` (tool missing), `blocked` (unsafe command). Required means: latest run passed **and** fresh.

**Stages.** `per-head` covers per-head required checks and is what `test`, `verify` and `review` consult. `final` adds the adapter gates marked `"final": true` (the repository's broad merge gate) and is what `submit-pr` and contract completion consult. Stages only read recorded results; they never re-run a check.

Gate verdicts: `pass`; `fail` (failed, stale, never run, skipped, blocked, unmapped criterion, bugfix without a before-fix failure); `degraded` (a required tool is unavailable, or nothing is runnable): completion needs `task-contract.mjs accept-degraded --reason`, and the report keeps the label; `error` (the gate itself broke): never success, exit 2.

Enforcement: the graph refuses `complete` as described in the [graph contract](graph-contract.md#task-contract-and-lifecycle-stages); `task-contract.mjs complete` re-checks the final gate, open blocking questions and the required review kind; the Stop hook blocks a completion claim over a failing gate (judged at the graph's stage: the per-head gate before `submit-pr`, the final gate from `submit-pr` on, so an early claim is not asked for the merge gate), but neither blocks nor nudges while a tracked verification run or heavy job is in progress (waiting is not completion and never counts as passing). A pre-existing failure with a clean-baseline run and an unchanged signature is reported separately and does not block unrelated work (never when a criterion depends on it). For a bug, add a regression check that does not mirror the implementation and show it failing first (`--phase before-fix`); waive with `waive-regression --reason` only when a test is impractical. Prose-only changes need no invented tests.

## Bounded loops and recovery

| Loop | Limit (default) | At the limit | Recovery |
| --- | --- | --- | --- |
| Stop-gate repair blocks | `verification.maxRepairAttempts` (3) | checkpoint, contract `blocked` with evidence, stop allowed | `task-contract.mjs unblock` |
| Claims with no code change | `verification.maxNoProgress` (2) | same | same |
| Same failure signature | `verification.maxRepeatedFailures` (3) | same | same |
| Check duration | `verification.checkTimeoutSeconds` (600) | run recorded `failed` (timeout) | raise the limit or fix the check |
| Graph node attempts | per-node budgets | workflow `blocked` | `graph-state.mjs resume --reset-attempts <node> --reason` (at most 2 per node) |
| Auto-continue nudges | 5 per milestone | stop nudging | continue by hand or `/deliveryiq:resume` |
| Builder `PARTIAL` continuations | 2 per assignment | stop; budget-exceeded procedure | see [adaptive delivery](adaptive-delivery.md#profiles-and-budgets) |
| Identical failed attempts / commands | `loops.identicalAttemptLimit` (3) | checkpoint, recommend a fresh context with a revised hypothesis | start a new session from the checkpoint |
| User corrections | `loops.correctionLimit` (3) | same | same |
| Out-of-scope edits | `loops.driftLimit` (3) | same | widen `likelyFiles` or revert |
| Exploration | `exploration.maxFiles` 40 / `maxSearches` 60 | one notice: record unknowns, proceed | none needed |

Profile budgets (fix loops, review cycles, elapsed time) are in [adaptive delivery](adaptive-delivery.md#profiles-and-budgets). `attempt start --hypothesis` refuses a hypothesis that already failed; state a revised one. The Stop hook's counters live in the contract, so they survive a restart. Disable the gate with `DELIVERYIQ_NO_VERIFY_GATE=1` or `verification.gateOnStop: false`. A broken hook or gate prints a visible message and never reports success. DeliveryIQ cannot clear or compact a running session: it checkpoints and recommends a new one.

## Checkpoint and resume

`task-checkpoint.mjs write` stores, redacted and bounded: original objective, user corrections, accepted decisions, current and superseded assumptions, open questions, changed files, revision and code fingerprint, verification status, graph position, remaining work, blockers, failed attempts (temporary, labeled), and the exact **next action**. No transcript is stored. Its shape mirrors the CLI conversation-memory checkpoint (goal, decisions, blockers, next action, git facts), which remains the cross-session store; this file does not duplicate it.

Written automatically on `PreCompact`, on a loop-limit exit, on `block`, and by `/deliveryiq:handoff`. Retention: `checkpoint.keep` (5) files and `checkpoint.retainDays` (30).

`task-checkpoint.mjs resume [--brief]` (and the `SessionStart` hook for `startup|resume|compact`) loads only that state, then re-checks it: unchanged code → continue from the next action; changed code → list changed files, mark evidence stale, flag assumptions that touch them for revalidation, and put **superseded assumptions under "do not restore"**. The brief states it is recorded state, not an instruction, and grants no permission.
