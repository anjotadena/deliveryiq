---
sidebar_position: 11
title: /deliveryiq:deliver
description: Run the full intake-to-pull-request delivery graph.
---

# `/deliveryiq:deliver`

## Purpose

Executes the complete issue-to-PR delivery workflow: intake, analysis, challenge, plan approval, implementation, tests, runtime verification, independent reviews, bounded repair loops, and PR submission. This is DeliveryIQ's primary command — see [Architecture overview](/architecture/overview) for the full node-by-node contract.

## Syntax

```text
/deliveryiq:deliver <goal|owner/repo#issue> [--auto-pr]
```

## Arguments

`<goal|owner/repo#issue>` — a free-text goal, or an issue reference such as `owner/repo#123`.

## Options

| Flag | Effect |
| --- | --- |
| `--auto-pr` | Skip the explicit confirmation step before commit/push/PR creation. Every other gate (approval of the plan, tests, verification, review) still applies. |

## Prerequisites

Runs `scaffold-repo.mjs verify` first; managed-artifact drift or an invalid `.claude/deliveryiq.json` blocks write stages until resolved (absence of a scaffold is fine). If unfinished workflow state exists for a different goal, it is summarized rather than silently overwritten.

## What happens

Initializes or resumes durable state, then drives the full graph described in [Architecture overview](/architecture/overview#node-contracts): `intake → analyze → challenge → plan → approve → implement → test → verify → review → submit-pr → monitor-pipeline → resolve-review-comments → update-work-item → done`. A `test`/`verify`/`review`/`monitor-pipeline`/`resolve-review-comments` failure routes back to `implement`, invalidating and re-running the stages after it. Pauses for explicit human approval after `plan`, and (unless `--auto-pr`) again before commit/push/PR.

At the end of `implement`, `doc-intel.mjs impact --base <base branch>` checks the branch diff, plus uncommitted and untracked files, for documentation impact. Documentation is needed when one of these changed:
- a public contract;
- the database;
- configuration;
- deployment;
- security;
- the CLI;
- a user-facing surface;
- a dependency manifest, when it is the only thing that changed;
- a file that an existing document cites.

When documentation is needed, [`/deliveryiq:doc-coauthoring`](/commands/doc-coauthoring) runs in update mode, scoped to the reported categories and documents. The documentation then sits in the same diff that `test` and `review` examine, so it adds no review loop of its own. Otherwise documentation is recorded as not applicable.

## Agents used

Across the full graph: `deliveryiq:repo-analyzer`, `deliveryiq:requirements-challenger`, `deliveryiq:architect`, `deliveryiq:implementer`, `deliveryiq:test-engineer`, `deliveryiq:verification-engineer`, `deliveryiq:staff-reviewer`, `deliveryiq:security-reviewer`, and `deliveryiq:pr-engineer` — or their routed project-specific equivalents per stage.

## Files modified

Source, test, and configuration files within the approved plan's scope, plus the documentation that `doc-intel.mjs impact` names; `.claude/deliveryiq/state.json` and `.claude/deliveryiq/events.jsonl` throughout.

## External side effects

Issue/work-item reads, a Git branch/commit/push, a pull-request create/update, CI-check polling, PR-comment reads/replies, and a final work-item update — every write previewed, confirmed, and read back.

## Output

A completed pull request whose evidence satisfies every node's contract, plus a final report — or, if it cannot proceed safely, a typed stop (`blocked`, `needs-human`, `policy-denied`, or `security-escalation`) with a concise reason and recommended human decision.

## Examples

```text
/deliveryiq:deliver owner/repository#123
```

```text
/deliveryiq:deliver owner/repository#123 --auto-pr
```

## Common errors

See [Starting new work](/usage/starting-new-work) and [Troubleshooting](/troubleshooting/common-issues) for `BLOCKED`/`needs-human` outcomes, invalid-adapter blocks, and stale evidence.

## Related commands

Runs [`/deliveryiq:analyze`](/commands/analyze), [`/deliveryiq:challenge`](/commands/challenge), [`/deliveryiq:plan`](/commands/plan), [`/deliveryiq:implement`](/commands/implement), [`/deliveryiq:test`](/commands/test), [`/deliveryiq:verify`](/commands/verify), [`/deliveryiq:review`](/commands/review), and [`/deliveryiq:submit-pr`](/commands/submit-pr) as graph nodes. Interrupted work resumes with [`/deliveryiq:resume`](/commands/resume).
