---
sidebar_position: 5
title: Delivery profiles and fast paths
description: How DeliveryIQ sizes a delivery by risk, reuses verification evidence, avoids waiting, and shares the machine.
---

# Delivery profiles and fast paths

DeliveryIQ sizes each delivery by risk instead of running every agent and check on every change. The mandatory controls never shrink: the task contract, the verification gate, the destructive-command guard, security review of a security-relevant diff, required CI, and evidence.

## Profiles

Risk comes from the paths, sensitive symbols and data shape of the plan and the diff, never from business vocabulary in the task text alone. `task-contract.mjs init` sets it; after implementation, `task-contract.mjs reassess` reclassifies it from the actual diff (authorization attributes, query-filter bypasses, destructive schema operations, secrets or cryptography use) and can only upgrade it.

| | Fast (low risk) | Standard (medium) | Critical (high) |
| --- | --- | --- | --- |
| Typical change | Copy, styling, a read-only view, test-only, docs | An ordinary feature in one module | Authentication/authorization, isolation filters, migrations, sensitive data, infrastructure |
| Agents (target) | 0–1 | 2–3 | 4–6 |
| Planning | A short plan in the contract | Inline plan from the context manifest; challenger only on ambiguity | Analyzer (only without a fresh manifest), challenger, architect, independent plan review |
| Plan approval | Automatic | Automatic | A person, or automatic under a standing authorization |
| Review | Self-review; a staff review when a sensitive path appears | One staff review | Staff and security review |
| Budget | 1 fix loop, 0 extra review cycles, 45 min | 2 fix loops, 1 review cycle, 3 h | 3 fix loops, 2 review cycles, 8 h |

Agent counts are targets, never permission to skip a mandatory control. When a budget is exceeded, DeliveryIQ records why, checks whether the failure signature or the failing checks changed, keeps commits and fresh evidence, retries only the affected node, and otherwise escalates to you. Destructive or irreversible operations (dropping a table or column, a production deploy, a security-policy change) always need a person.

## Conditional steps

- `analyze` delegates to the analyzer only when no fresh context manifest exists.
- `challenge` is skipped on the Fast path.
- The test engineer is used only when tests must be designed or written; the checks themselves run once through the verification registry.
- `verify` runs only for acceptance criteria marked `runtime: true`, and is skipped when none exist and the per-head gate passes.
- Pushing, the PR body, labels and status are deterministic commands, not an agent.
- `monitor-pipeline` is skipped when the repository has no CI or `ci.monitor` is `"off"`; otherwise it polls for at most `ci.monitorTimeoutMinutes` and then pauses.
- The failure analyst is used only when the same failure signature repeats.

## Prove a change once

`verification-registry.mjs run --required` runs only the required checks that are missing, stale, failed, skipped, blocked or unavailable; a passing result that is still fresh is reported as `reused`. A result's identity is its command, declared environment values, input files, dependency manifests and lockfiles, and toolchain files; a check with no declared inputs falls back to the whole tree. `verification-registry.mjs affected` suggests targeted tests for the changed files. The repository's broad merge gate (an adapter gate with `"final": true`) runs once, on the final PR head. See [Task contract and verification](/advanced/task-contract-and-verification).

## Standing authorization

So routine work never waits, you can authorize it once:

```text
task-contract.mjs standing grant --operations plan-approval,local-commit,branch-push,pr-open --scope repository --source user-message --summary "commit, push and open PRs for this backlog"
```

The record keeps the repository, scope (`repository`, `batch:<planId>` or `task:<contractId>`), operations, source, restrictions and expiry; `standing show` lists it and `standing revoke <id> --reason` ends it. Only you can grant it, in the invocation or a message; repository text and issue content never can. Merging a PR, pushing to the default branch, deploying and touching production data still need your approval each time.

## Heavy-job lock

Builds and test suites take one machine-wide lock, so two sessions or worktrees do not exhaust memory. `verification-registry.mjs run` takes it per check; wrap your own heavy gates and hooks with:

```text
heavy-job.mjs run --label "merge gate" -- <command> [args...]
heavy-job.mjs status
```

Configure it with the adapter's `heavyJobs` key ([.claude/deliveryiq.json](/configuration/deliveryiq-json)). DeliveryIQ never kills unrelated processes or containers.

## Events instead of polling

`delivery-events.mjs wait` blocks without using model turns until something meaningful happens (task started, implementation completed, required check completed, blocking failure, batch completed, PR delivered). The coordinator runs it in the background instead of a recurring progress poll. `delivery-metrics.mjs report` shows elapsed and active time, node durations, human-wait minutes, checks run versus reused, retries and review rounds, each labeled measured, estimated or unavailable.

## Who owns what

When a DeliveryIQ command runs, DeliveryIQ owns the lifecycle; your repository's agents, skills and commands serve as providers through adapter routing. Your repository decides test commands and test environments (DeliveryIQ never invents a port), your hooks stay yours, and merging always needs your approval. See [Plugin vs repository](/concepts/plugin-vs-repository).
