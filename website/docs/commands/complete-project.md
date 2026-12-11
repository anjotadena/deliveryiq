---
sidebar_position: 18
title: /deliveryiq:complete-project
description: Audit an existing repository end to end and drive its remaining modules to completion with dependency-ordered parallel workstreams.
---

# `/deliveryiq:complete-project`

## Purpose

Analyzes an entire existing, partially implemented repository — not one issue — discovers its
real product/domain modules from actual architecture, determines what's complete, partial,
broken, missing, or unknown per module, builds a dependency graph between modules and shared
components, and executes the remaining work as dependency-ordered waves of isolated, ownership-
bounded parallel workers. See [Architecture overview](/architecture/overview) for how this relates
to the single-issue `deliver` graph, and the plugin's `references/project-completion.md` contract
for the full phase-by-phase detail this command follows.

## Syntax

```text
/deliveryiq:complete-project [--max-workers <n>] [--dry-run] [--resume]
```

## Options

| Flag | Effect |
| --- | --- |
| `--max-workers <n>` | Overrides the concurrency limit for this run (default 3, or the repository's `.claude/deliveryiq.json` `completion.parallelism.maxWorkers`). Never launches more workers than there are independent workstreams in the current wave regardless of this setting. |
| `--dry-run` | Stops after presenting the wave plan for approval, without launching any worker. |
| `--resume` | Explicit resume; also happens automatically when an unfinished run is detected. |

## Prerequisites

Runs `scaffold-repo.mjs verify` first; managed-artifact drift or an invalid `.claude/deliveryiq.json` blocks write stages until resolved (absence of a scaffold is fine). If an unfinished completion run exists (`.claude/deliveryiq/completion/<runId>/`), it is summarized and resumed rather than duplicated.

## What happens

Drives: `Repository Audit → Module Discovery → Gap Analysis → Dependency Analysis → Workstream Planning → Human review (unless an explicit autonomous mode is configured) → Parallel Implementation → Module Verification → Integration Verification → Completion Report`.

Each worker runs its own targeted tests; one consolidated review covers the integrated result, with an earlier security pass only for workstreams that touch a high-risk area. The work lands as one consolidated pull request unless risk, rollback, deployment target or review size calls for more. Fewer workers start when disk or memory is short.

Each writing workstream runs in its own isolated Git worktree and branch. A worker's write access is bounded to its assigned paths and enforced by a `PreToolUse` hook, not just its prompt — an attempt outside that boundary is denied with the offending path and reason. A worker that needs a shared/core-code change must request a decision from the orchestrating session rather than edit it directly. One worker's failure never discards another independent worker's already-verified work; a newly discovered cross-module coupling stops the affected change and triggers a replan instead of forcing the original plan.

## Agents used

`deliveryiq:repo-analyzer` (discovery), `deliveryiq:architect` (gap audit, dependency graph, wave planning), `deliveryiq:requirements-challenger` (ambiguous business behavior), `deliveryiq:implementer` (one per workstream), `deliveryiq:staff-reviewer` and `deliveryiq:security-reviewer` (parallel read-only review once a workstream stabilizes), the verification registry's final gate for integration verification (`deliveryiq:verification-engineer` only for runtime scenarios), and [`/deliveryiq:submit-pr`](/commands/submit-pr) for the pull request — or their routed project-specific equivalents.

## Files modified

Source, test, and configuration files within each workstream's approved write boundary, inside that workstream's own worktree; `.claude/deliveryiq/completion/<runId>/` (run state, module/dependency-graph/wave/worker/lock/integration/audit records) in the main working tree.

## External side effects

A Git branch, commit, push and pull request through `submit-pr` (one consolidated PR by default) — every write authorized and read back, same as `deliver`. A worker starts at most 3 times.

## Output

A completion report: modules discovered/completed/partial, before/after completion percentages per module, remaining backlog by priority (P0-P3) with anything intentionally deferred explained, build/test/integration/security status, and PR references — or, if it cannot proceed safely, a paused run with a concise blocker and recommended human decision.

## Examples

```text
/deliveryiq:complete-project
```

```text
/deliveryiq:complete-project --max-workers 2 --dry-run
```

## Common errors

An ownership-overlap or concurrency-limit error at worker initialization means the wave plan needs narrower boundaries or fewer concurrent workstreams — see [Troubleshooting](/troubleshooting/common-issues). A `WRITE DENIED` during implementation means a worker attempted a path outside its assigned ownership; that is the hook working as intended, not a bug to bypass.

## Related commands

Delegates bounded per-workstream implementation through the same [`deliveryiq:implementer`](/agents/implementer) loop [`/deliveryiq:deliver`](/commands/deliver) uses for a single issue. Interrupted runs resume with the same command; [`/deliveryiq:resume`](/commands/resume) is for a single-issue `deliver` graph, not a completion run. [`/deliveryiq:doctor`](/commands/doctor) diagnoses plugin/hook health if the ownership guard isn't behaving as expected.
