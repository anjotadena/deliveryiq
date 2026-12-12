---
sidebar_position: 1
title: deliveryiq.json reference
description: Every supported property of .claude/deliveryiq.json.
---

# `deliveryiq.json` reference

`.claude/deliveryiq.json` connects DeliveryIQ's reusable graph to project-specific skills, agents, and quality gates. It is optional — a repository with no adapter simply uses DeliveryIQ's defaults everywhere. DeliveryIQ validates it against [`repository-adapter.schema.json`](https://github.com/anjotadena/deliveryiq/blob/main/plugins/deliveryiq/schemas/repository-adapter.schema.json) before any write stage runs; an invalid adapter blocks those stages until fixed.

:::note File name
The adapter file is `.claude/deliveryiq.json` — **JSON**, not YAML.
:::

## Properties

| Property | Type | Required | Default | Description |
| --- | --- | :---: | --- | --- |
| `version` | `1` (const) | ✅ | — | Schema version; must be exactly `1`. |
| `provider.workItems` | `"github"` \| `"azure-devops"` \| `"none"` | — | `"github"` | Which system `deliver`, `daily`, and the task skills use for issues/work items and PR handling. |
| `routing.<stage>` | object | — | — | Per-stage routing to a project skill/agent. Keys must be one of the [routable stages](/architecture/agent-routing#routable-stages). |
| `routing.<stage>.agent` | string (`^[a-z0-9]+(-[a-z0-9]+)*$`) | — | — | Name of a project agent under `.claude/agents/` to delegate this stage to. |
| `routing.<stage>.skills` | string[] (same pattern, unique) | — | `[]` | Project skills to invoke before delegating this stage. |
| `completion.parallelism.maxWorkers` | integer (1–12) | — | `3` | Upper bound on concurrent [`/deliveryiq:complete-project`](/commands/complete-project) workers. |
| `completion.requiredChecks` | string[] (≤ 50, each 1–200 chars) | — | — | CI checks (a workflow file such as `ci.yml`, or an exact check-run name) that must pass on the target-branch commit before the DeliveryIQ CLI reports a merged pull request as closable. Read only for a trusted repository. See [CLI pipeline](/cli/pipeline). |
| `hooks[]` | array of `{ id, event, argv, kind, timeoutMs?, onFailure? }` | — | `[]` | Executable hooks for the DeliveryIQ **CLI** runtime (not Claude Code hooks). `kind` is `validate` (only on `node.before-enter` or `tool.before`, and can only tighten a decision) or `log`. `argv` is run without a shell. Loaded only for a trusted repository. See [CLI hooks](/cli/hooks). |
| `handoff.staleAfterHours` | number (> 0) | — | `24` | Age after which a [handoff](/commands/handoff) is `stale` and its evidence must be rechecked. |
| `handoff.expireAfterHours` | number (> 0) | — | `336` | Age after which a handoff is `expired` and must be reconstructed. |
| `handoff.track` | boolean | — | `false` | `true` lets handoffs be committed. By default a self-ignoring `.gitignore` keeps them out of commits. |
| `handoff.contextBudget.warnAtTokens` | integer (≥ 1000) | — | — | Opt-in [handoff reminder](/hooks/stop#optional-handoff-reminder) threshold, compared against the last recorded API usage. |
| `autoContinue.enabled` | boolean | — | `true` | `false` turns off the [auto-continue stop gate](/hooks/stop) for this repository. |
| `autoContinue.maxNudges` | integer (1–200) | — | `5` per milestone | How many times the stop gate sends one session back to work before it lets the turn end. It never nudges while a tracked verification run or heavy job is in progress. |
| `verification.maxRepairAttempts` | integer (1–10) | — | `3` | How many times the [completion gate](/advanced/task-contract-and-verification#bounded-loops) blocks a completion claim over failing checks before it checkpoints and lets the turn end. |
| `verification.maxNoProgress` | integer (1–5) | — | `2` | Consecutive completion claims with no code change before the gate exits. |
| `verification.maxRepeatedFailures` | integer (1–10) | — | `3` | Consecutive claims with the same failing signature before the gate exits. |
| `verification.checkTimeoutSeconds` | integer (1–7200) | — | `600` | Timeout for one verification-registry check. |
| `verification.gateOnStop` | boolean | — | `true` | `false` disables the completion gate on `Stop`. |
| `exploration.maxFiles` / `exploration.maxSearches` | integer (5–500) | — | `40` / `60` | Exploration budget before the agent is told to log unknowns and plan. |
| `loops.identicalAttemptLimit` | integer (2–10) | — | `3` | Identical failed attempts or commands before a checkpoint and a fresh context are recommended. |
| `loops.correctionLimit` | integer (2–10) | — | `3` | User corrections before the same recommendation. |
| `loops.driftLimit` | integer (2–20) | — | `3` | Edits outside the task contract's likely files before the same recommendation. |
| `checkpoint.keep` / `checkpoint.retainDays` | integer (1–50) / (1–365) | — | `5` / `30` | Retention of task checkpoints. No transcripts are stored. |
| `autonomy.planApproval` | `"auto"` \| `"human"` | — | `"auto"` | `"human"` requires a person to approve every plan. Irreversible operations always do; high-risk plans do in `supervised` mode (unless a [standing authorization](/concepts/delivery-profiles#standing-authorization) covers plan approval) and in `strict` mode. |
| `autonomy.permissionMode` | `"auto"`/`"autonomous"` \| `"supervised"` \| `"strict"` | — | `"autonomous"` | Minimum [permission mode](/hooks/pre-tool-use#permission-modes) for this repository. It only tightens the user's `DELIVERYIQ_PERMISSION_MODE` (default `autonomous`); it can never select `unrestricted`. |
| `autonomy.highRiskPaths` | string[] (globs) | — | `[]` | Paths that make a task high risk. |
| `qualityGates.required` | array | — | `[]` | Additional required quality-gate commands, added to every stage/final gate set and to the [verification registry](/advanced/task-contract-and-verification#verification-registry). |
| `qualityGates.required[].id` | string (`^[a-z0-9]+(-[a-z0-9]+)*$`) | ✅ (within entry) | — | A short identifier for the gate. |
| `qualityGates.required[].command` | string | ✅ (within entry) | — | The exact command to run. |
| `qualityGates.required[].source` | string | ✅ (within entry) | — | Where this command was discovered (for example a CI workflow file), for auditability. |
| `qualityGates.required[].timeoutSeconds` | integer (1–7200) | — | — | Optional timeout for the gate command. |
| `qualityGates.required[].inputs` | glob[] | — | — | Files that form the check's evidence identity, with dependency manifests, lockfiles and toolchain files. Without inputs (its own or inherited from an acceptance criterion), any change makes the result stale. |
| `qualityGates.required[].final` | boolean | — | `false` | Marks the repository's broad merge gate. It runs only with `run --required --final`, once on the final PR head. |
| `qualityGates.required[].env` | string[] | — | — | Names of environment variables whose values are part of the evidence identity. |
| `heavyJobs` | `{ enabled, maxConcurrent, memoryPerJobGb, waitSeconds }` | — | enabled, 1 job | The machine-wide [heavy-job lock](/concepts/delivery-profiles#heavy-job-lock) for builds and tests. The lock directory is machine-wide (`DELIVERYIQ_HEAVY_LOCK_DIR`). |
| `ci.monitor` | `"auto"` \| `"off"` \| `"required"` | — | `"auto"` | Whether `monitor-pipeline` runs. `"off"` (or a repository without CI) skips it. |
| `ci.monitorTimeoutMinutes` | integer | — | `30` | How long `monitor-pipeline` polls before the run pauses. |
| `models.builder` / `models.reviewer` | `"opus"` \| `"sonnet"` \| `"haiku"` \| `"inherit"` | — | — | Model override the coordinator passes when spawning implementer and reviewer agents. Your own model settings come first. |

`additionalProperties` is `false` at every level — an unrecognized property makes the adapter invalid.

## Adaptive integration fields

| Field | Type | Meaning |
| --- | --- | --- |
| `integration.mode` | `integrate` \| `enhance` \| `optimize` | Ceiling on what DeliveryIQ may change in this repository's own configuration. It only lowers what you have granted locally; it cannot grant anything. See [Integration modes](/repositories/integration-modes). |
| `integration.orchestrator` | `deliveryiq` \| `project:<agent>` | Who coordinates a delivery. Default `deliveryiq`. |
| `capabilities.<capability>` | `{ agent?, skills? }` | Explicit provider for a capability (`requirements-analysis`, `business-validation`, `architecture-analysis`, `implementation`, `security-review`, `test-execution`, `code-review`, `documentation`, `pr-management`, `deployment-validation`). Consulted before discovery. |
| `domains.experts` | `{ domain: agent }` | Maps a discovered domain word to the project agent that is its expert. |
| `domains.ignore` | string[] | Words that are not business domains here. |
| `domains.provisionAfter` | 1-20 | Tasks needing an uncovered domain before a persistent specialist is recommended (default 3). |

## Batch delivery and worktrees

Limits for [delivering several tasks at once](/usage/batch-delivery). They never authorize a commit, push or pull request.

| Property | Type | Default | Description |
| --- | --- | --- | --- |
| `batch.mode` | `"adaptive"` \| `"batch"` \| `"single"` | `"adaptive"` | Default grouping when `--mode` is not given. |
| `batch.workspace` | `"worktree"` \| `"checkout"` | `"worktree"` | One worktree per batch, or work in the current checkout. |
| `batch.maxParallel` | integer (1–6) | `2` | Agents that may work at the same time. |
| `batch.maxTaskAttempts` | integer (1–5) | `3` | Attempts before a task is blocked. |
| `batch.maxTaskRetries` | integer | `2` | How often `batch-state.mjs retry` may give a blocked task another try; the lifetime attempt count is kept. |
| `batch.reviewBudget` | integer | `24` | Effort points (small 1, medium 3, large 8) one pull request may hold. |
| `batch.unitBudget` | integer | `4` | Effort points of small tasks one agent may receive together. |
| `batch.softContextTokens` / `batch.hardContextTokens` | integer | `80000` / `160000` | Size at which an agent is told to hand off; size above which an assignment is reported as too large. |
| `batch.reviewPartitionLines` | integer | `1500` | Changed lines above which the review is split by area. |
| `worktrees.minFreeGb` | number | `5` | A worktree that would leave less free disk than this is not created. |
| `worktrees.lowFreeGb` | number | `20` | Below this, nothing runs in parallel. |
| `worktrees.memoryPerAgentGb` | number | `2` | Free memory needed for each additional agent. |
| `worktrees.autoCleanup` | boolean | `true` | `false` keeps landed worktrees; remove them with `worktree.mjs remove <path>`. |

`DELIVERYIQ_WORKTREE_ROOT` moves the worktrees out of `.claude/worktrees/`. It is an environment variable on purpose: a repository cannot choose a location on your disk.

## Routable stages

`analyze`, `challenge`, `plan`, `implement`, `test`, `verify`, `review`, `submit-pr`, `monitor-pipeline`, `resolve-review-comments`, `update-work-item`.

`intake` and `approve` cannot be routed — they are always DeliveryIQ-owned.

## Full example

```json title=".claude/deliveryiq.json"
{
  "version": 1,
  "provider": {
    "workItems": "github"
  },
  "routing": {
    "implement": {
      "agent": "payments-implementer",
      "skills": ["payments-domain", "tenant-security"]
    },
    "test": {
      "agent": "payments-test-engineer",
      "skills": ["integration-test-harness"]
    }
  },
  "qualityGates": {
    "required": [
      {
        "id": "build",
        "command": "dotnet build PaymentSpace.sln --no-restore",
        "source": "azure-pipelines.yml",
        "timeoutSeconds": 900
      }
    ]
  }
}
```

## What this cannot do

Routing may **add** quality-gate commands and **narrow** permissions. It cannot skip human approval, evidence, testing, runtime verification, independent review, security review, or Git-safety rules — see [What routing can and cannot do](/architecture/agent-routing#what-routing-can-and-cannot-do).

## Related

[Agent routing](/architecture/agent-routing), [Plugin settings](/configuration/plugin-settings), [Repository scaffolding](/repositories/scaffolding).
