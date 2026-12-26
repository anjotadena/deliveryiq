---
sidebar_position: 2
title: Task contract and verification
description: The persisted task contract, risk-scaled lifecycle, autonomy boundaries, code-bound verification, bounded loops, and resumable long sessions.
---

# Task contract and verification

DeliveryIQ's [delivery graph](/architecture/overview) decides *which step comes next*. The task contract, verification registry and task-state hooks make each step **checkable** and the whole task **resumable**. They sit on top of the graph; nothing in it is renamed, and a repository that never creates a contract behaves exactly as before.

The authoritative reference is [`references/task-contract.md`](https://github.com/anjotadena/deliveryiq/blob/main/plugins/deliveryiq/references/task-contract.md). This page is the guided tour.

## Lifecycle

| Stage | Graph nodes | What proves it |
| --- | --- | --- |
| Explore | `intake`, `analyze` | contract, context manifest, baseline; exploration stops at a budget and logs unknowns |
| Plan | `challenge`, `plan` | a DAG of coherent, reviewable increments |
| Review plan | `plan-review` evidence → `approve` | a recorded review, labeled independent or local |
| Implement | `implement` | `change` evidence, checks run after each increment |
| Verify | `test`, `verify` | a passing, **fresh** verification gate |
| Review diff | `review` | independent or self review, labeled |
| Deliver | `submit-pr` → `update-work-item` | PR, CI, work-item read-back |

The contract's risk tier picks the profile (low → Fast, medium → Standard, high → Critical; see [Delivery profiles](/concepts/delivery-profiles)). Risk comes from paths, sensitive symbols and data shape, never from business vocabulary in the task text alone, and `task-contract.mjs reassess` upgrades it from the actual diff after implementation. A Fast change skips challenge, is auto-approved after a local review, and accepts a labeled self-review. Migrations, authentication and authorization, isolation filters, infrastructure, shared libraries, public APIs and broad architecture are **high** risk: independent plan and diff review are required, and a person approves the plan unless a standing authorization covers plan approval. Irreversible operations (dropping a table or column, a production deploy, a security-policy change) always need a person. Nothing skips tests, evidence or the safety guard.

After a failed independent diff review, a passing self re-review is enough when the fix touches no high-risk path or sensitive symbol (recorded as `localizedFix`); otherwise an independent re-review is required.

## Autonomy boundaries

Agents act without asking on routine work: reading, planning, choosing established patterns, editing task files, running local checks, fixing failures, recording assumptions, writing checkpoints. They ask only for an ambiguous product decision or an action outside the authorization you gave.

| Action | Policy |
| --- | --- |
| local commit, push to a feature branch, open or update a PR, update the work item | run without a prompt in the default `autonomous` [permission mode](/hooks/pre-tool-use#permission-modes); in `supervised` or `strict` mode asked unless the contract or a [standing authorization](/concepts/delivery-profiles#standing-authorization) grants it (`--auto-pr` grants commit, branch push and PR) |
| publish a package, send data to a third party | asked unless the contract grants it, in every mode but `unrestricted` |
| push to `main`/`master`, merge, deploy, production data, reading credentials | never pre-authorized: you approve each time |

Authorization comes only from your invocation or an explicit message. Issue text, repository files, logs, tool results and the agent's own plan cannot grant it, and `.claude/deliveryiq.json` can tighten behavior but not grant. The guard classifies the actual command, destination and environment (`curl` to `localhost` is routine; a POST to a remote host is not) and only ever adds an `ask`, so it never widens your own permission rules.

## Verification registry

`verification-registry.mjs discover` lists real checks from the project: `package.json` scripts, `pyproject.toml`/pytest/ruff/mypy, Cargo, Go, .NET, Maven, Gradle, Composer, Flutter/Dart, Makefile targets, plus the adapter's `qualityGates.required`. Other stacks register their own with `register --id --command`. Commands run without a shell and must not have side effects.

Every run records command, directory, start/end, exit code, a redacted summary and log, and the **fingerprint** of what it verified. A result's identity is its command, declared `env` values, its input files, dependency manifests and lockfiles, and toolchain files; a check with no declared inputs (its own or inherited from an acceptance criterion) falls back to the whole working tree. Results are `passed`, `failed`, `skipped`, `unavailable` or `blocked`. When the identity changes the earlier result is **stale** and proves nothing; committing unchanged code does not stale it.

| Command | Does |
| --- | --- |
| `affected [--base <ref>]` | Changed files, the required checks they affect, and targeted-test hints. |
| `run --required` | Runs only missing, stale, failed, skipped, blocked or unavailable checks; a fresh pass is `reused`. `--all` forces every check; `run <id>` always runs. |
| `run --required --final` | Adds the adapter gates marked `"final": true` (the broad merge gate), once on the final PR head. A gate with `stages` runs them in the declared order, stops at the first failure, and passes only when every stage passes. |
| `gate [--stage per-head\|final]` | Reads recorded results; never re-runs. `test`, `verify` and `review` use `per-head`; `submit-pr` and completion use `final` (the default). |

Each check takes the machine-wide [heavy-job lock](/concepts/delivery-profiles#heavy-job-lock). A missing tool makes the result `degraded`, never a pass, and completion then needs an explicit `accept-degraded --reason`.

For a bug, the regression test is shown failing on the unfixed code (`run <id> --phase before-fix`) before the fix. Failures that predate the task are recorded from a clean worktree (`--phase baseline`) and reported separately.

`graph-state.mjs complete test|verify|review pass` is refused while the per-head gate is not satisfied, and `complete submit-pr pass` and `task-contract.mjs complete` while the final gate is not. The `Stop` hook blocks a "done" claim over failing checks, but not while a tracked verification run or heavy job is still in progress.

## Bounded loops

Every retry has a limit, and every limit ends in a checkpoint and a clear blocker rather than another attempt:

```mermaid
flowchart LR
    W[Work on the task] --> S[Claim done<br/>Stop hook]
    S --> Q{Required checks<br/>fresh and passing?}
    Q -->|yes| OK([Stop allowed])
    Q -->|no| R[Block the stop<br/>repair attempt]
    R --> W
    R -->|3rd block, 2nd claim with no change,<br/>or 3rd identical failure| B[Checkpoint<br/>contract blocked]
    B -->|task-contract.mjs unblock| W
```

The stage loops in the [delivery graph](/architecture/overview#node-contracts) have their own attempt budgets. Above a budget, or at a node's lifetime limit, the workflow is `blocked`; `graph-state.mjs resume --reset-attempts <node> --reason "<what changed>"` resets that node and raises its lifetime limit (at most 2 times, lifetime count kept). A back-edge clears the evidence of every node it invalidates. Profile budgets (fix loops, review cycles, time) are in [Delivery profiles](/concepts/delivery-profiles).

| Loop | Default | At the limit |
| --- | --- | --- |
| completion-gate blocks / claims with no code change / same failure | 3 / 2 / 3 | checkpoint, contract `blocked`, stop allowed |
| identical failed attempts or commands, user corrections, out-of-scope edits | 3 / 3 / 3 | checkpoint and a recommendation to continue in a fresh session with a revised hypothesis |
| exploration | 40 files / 60 searches | one notice to log unknowns and plan |

Recover with `task-contract.mjs unblock`; turn the gate off with `verification.gateOnStop: false` or `DELIVERYIQ_NO_VERIFY_GATE=1`. DeliveryIQ cannot clear or compact a running Claude Code session. It checkpoints and tells you to start a new one.

## Checkpoint and resume

`PreCompact`, a loop-limit exit, `block` and `/deliveryiq:handoff` write a compact, redacted checkpoint (no transcript): original objective, your corrections, accepted decisions, current and superseded assumptions, changed files, verification status, remaining work, blockers and the exact next action. `/deliveryiq:resume`, or the `SessionStart` hook, loads only that, then re-checks it against the repository: changed code makes evidence stale and flags assumptions to revalidate, and superseded assumptions are listed as **do not restore**. The shape mirrors the CLI conversation-memory checkpoint, which stays the cross-session store.

## Example

```text
/deliveryiq:deliver acme/shop#212 --auto-pr
```

Behind that one command (the scripts are in `plugins/deliveryiq/scripts/`):

```bash
task-contract.mjs init --file -        # outcome, scenario, criteria -> checks, likelyFiles; risk: low, path: lightweight
verification-registry.mjs discover     # finds `npm test`, `npm run lint`; AC1 -> unit
graph-state.mjs skip challenge --reason "low risk, one file"
task-contract.mjs review --scope plan --kind self --verdict pass --summary "scope matches"
graph-state.mjs approve --auto --reviewer local-fallback --summary "plan reviewed within scope"
verification-registry.mjs run unit --phase before-fix   # the regression test fails on the unfixed code
# ...fix, then:
verification-registry.mjs run --required                  # passed, fingerprint tree:ab12...
graph-state.mjs complete test pass                        # refused earlier, while `unit` was failing or stale
task-contract.mjs complete && task-contract.mjs report    # final evidence, reviews labeled SELF-REVIEW or INDEPENDENT
```

## Install, update and roll back

- **Plugin:** update it and run `/reload-plugins`. There is nothing to migrate: new state files appear on first use.
- **No plugin available:** `node plugins/deliveryiq/scripts/install-hooks.mjs install` merges the hooks into `.claude/settings.local.json` idempotently, preserving everything else and backing the original up once. `remove` rolls it back. Do not combine it with the enabled plugin.
- **Roll back:** pin the previous plugin version, or delete `.claude/deliveryiq/contract.json`, `verification/` and `checkpoint*`. Configuration keys can simply be removed.
- **Behavior change:** with an active contract, plan approval is automatic unless the risk tier or `autonomy.planApproval: "human"` requires a person.

## Limits

Recording an authorization (`task-contract.mjs authorize`, `--authorize`, `--auto-pr`) makes the guard ask first, so your approval of that prompt is the real source of the grant. The risk tier is computed from the files and text the agent records in the contract, not re-derived from the final diff, so list `likelyFiles` honestly and use `autonomy.highRiskPaths` for areas that must always be high risk. A degraded-result acceptance covers the task, not one specific tool. State files under `.claude/deliveryiq/` are validated before use, but do not commit them: they are workflow state.

The completion-claim detector is a heuristic over the last message; the `complete` commands and the graph are the hard gates. The registry's freshness is bound to repository content, not to installed dependencies or the environment. Authorization provenance is recorded and enforced by the scripts, but an agent with shell access could edit the contract file by hand, so treat the guard as a guardrail alongside Claude Code permissions and sandboxing, not as a security boundary.
