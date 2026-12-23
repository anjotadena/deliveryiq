---
sidebar_position: 11
title: /deliveryiq:deliver
description: Run the full intake-to-pull-request delivery graph.
---

# `/deliveryiq:deliver`

## Purpose

Executes the issue-to-PR delivery workflow, for one task or for several planned together, sized by a risk profile (Fast, Standard, Critical; see [Delivery profiles](/concepts/delivery-profiles)): intake, analysis, plan approval, implementation, one verification pass, one consolidated review, bounded repair loops, and PR submission. This is DeliveryIQ's primary command — see [Architecture overview](/architecture/overview) for the full node-by-node contract.

## Syntax

```text
/deliveryiq:deliver <goal|owner/repo#issue ...> [--mode adaptive|batch|single|hotfix|parent] [--scope <domain>] [--auto-pr]
```

## Arguments

`<goal|owner/repo#issue>` — a free-text goal, or one or more issue references such as `owner/repo#123`. Several tasks are grouped into the fewest safe pull requests; see [Delivering several tasks at once](/usage/batch-delivery).

## Options

| Flag | Effect |
| --- | --- |
| `--mode <mode>` | How several tasks are grouped: `adaptive` (default), `batch`, `single`, `hotfix`, or `parent` (one parent issue and all its sub-issues in exactly one pull request). An issue with sub-issues selects `parent` by itself. |
| `--scope <domain>` | Deliver only the tasks of one area; the others are reported as out of scope. |
| `--auto-pr` | In `supervised` or `strict` [permission mode](/hooks/pre-tool-use#permission-modes), grants local commits, the branch push and PR creation for this task, so they need no confirmation (the default `autonomous` mode needs no grant for them). Every other gate (plan approval where required, tests, verification, review) still applies. A [standing authorization](/concepts/delivery-profiles#standing-authorization) can cover the same operations for a whole repository or batch. |

## Prerequisites

Runs `scaffold-repo.mjs verify` first; managed-artifact drift or an invalid `.claude/deliveryiq.json` blocks write stages until resolved (absence of a scaffold is fine). If unfinished workflow state exists for a different goal, it is summarized rather than silently overwritten.

## What happens

Initializes or resumes durable state, checks standing authorization, then drives the graph described in [Architecture overview](/architecture/overview#node-contracts): `intake → analyze → challenge → plan → approve → implement → test → verify → review → submit-pr → monitor-pipeline → resolve-review-comments → update-work-item → done`.

- The profile decides which nodes delegate to an agent and which run inline. `challenge` is skipped on the Fast path, `verify` when no criterion needs the running application, and `monitor-pipeline` when the repository has no CI.
- After `implement`, `task-contract.mjs reassess` reclassifies risk from the diff and can upgrade the profile.
- `test` runs `verification-registry.mjs run --required` once; `verify`, `review` and `submit-pr` reuse that evidence. The repository's final gate runs once, on the final PR head.
- A failure routes back to `implement`; the back-edge clears the evidence of every later node. A localized failure is a bounded correction with targeted re-verification. A repeated failure signature brings in the failure analyst.
- It pauses for a person only where required: an irreversible operation, an action outside the task (merge, default-branch push, deploy, production data), and in `supervised`/`strict` mode a critical plan without a standing authorization or (without `--auto-pr`) commit, push and PR.
- Progress is reported from events (`delivery-events.mjs wait`), not from a recurring poll.

With several tasks, the graph runs once per batch. `implement` then works through the assignments, each in a fresh agent context, and everything after it (tests, verification, review, pull request) happens once for the whole batch.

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

Only what the profile needs (Fast 0–1, Standard 2–3, Critical 4–6): `deliveryiq:implementer`, `deliveryiq:staff-reviewer`, and when their conditions hold `deliveryiq:repo-analyzer` (no fresh context manifest), `deliveryiq:requirements-challenger` (ambiguity or Critical), `deliveryiq:architect` (Critical), `deliveryiq:test-engineer` (tests must be written), `deliveryiq:verification-engineer` (runtime criteria), `deliveryiq:security-reviewer` (security-relevant diff) and `deliveryiq:failure-analyst` (repeated failure) — or their routed project-specific equivalents. The PR steps are deterministic commands. Adapter `models.builder` and `models.reviewer` set the model for spawned agents.

## Files modified

Source, test, and configuration files within the approved plan's scope, plus the documentation that `doc-intel.mjs impact` names; `.claude/deliveryiq/state.json` and `.claude/deliveryiq/events.jsonl` throughout. A batch also keeps its plan in `.claude/deliveryiq/batch/` and works in a Git worktree under `.claude/worktrees/`, which is removed once its work has landed.

## External side effects

Issue/work-item reads, a Git branch/commit/push, a pull-request create/update, bounded CI-check polling, PR-comment reads/replies, and a final work-item update — every write authorized (confirmed or covered by a grant) and read back. Builds and tests take the machine-wide heavy-job lock.

## Output

A completed pull request whose evidence satisfies every node's contract, plus a final report — or, if it cannot proceed safely, a typed stop (`blocked`, `needs-human`, `policy-denied`, or `security-escalation`) with a concise reason and recommended human decision.

## Examples

```text
/deliveryiq:deliver owner/repository#123
```

```text
/deliveryiq:deliver owner/repository#123 --auto-pr
```

```text
/deliveryiq:deliver #140 #142 #147 --mode batch --scope leave
```

```text
/deliveryiq:deliver owner/repository#257 --mode parent
```

The parent, its nested sub-issues and their open work become one plan and one pull request. See [Parent issues: one pull request](/usage/batch-delivery#parent-issues-one-pull-request).

## Common errors

See [Starting new work](/usage/starting-new-work) and [Troubleshooting](/troubleshooting/common-issues) for `BLOCKED`/`needs-human` outcomes, invalid-adapter blocks, and stale evidence.

## Related commands

Covers the work of [`/deliveryiq:analyze`](/commands/analyze), [`/deliveryiq:challenge`](/commands/challenge), [`/deliveryiq:plan`](/commands/plan), [`/deliveryiq:implement`](/commands/implement), [`/deliveryiq:test`](/commands/test), [`/deliveryiq:verify`](/commands/verify), [`/deliveryiq:review`](/commands/review), and [`/deliveryiq:submit-pr`](/commands/submit-pr) as graph nodes. Interrupted work resumes with [`/deliveryiq:resume`](/commands/resume).
