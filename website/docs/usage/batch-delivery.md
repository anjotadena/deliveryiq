---
sidebar_position: 3.5
title: Delivering several tasks at once
description: One plan, few pull requests, a fresh agent context per assignment, and worktrees that clean themselves up.
---

# Delivering several tasks at once

Give [`/deliveryiq:deliver`](/commands/deliver) more than one task and it plans them together instead of running the whole workflow once per task:

```text
/deliveryiq:deliver #140 #142 #147
/deliveryiq:deliver "the open leave-management issues" --mode batch --scope leave
/deliveryiq:resume
/deliveryiq:status
```

```mermaid
flowchart TD
    A[Analyze all tasks once] --> B[Group into the fewest safe batches]
    B --> C[One branch and one worktree per batch]
    C --> D[Agent 1: fresh context, commits, hands off, ends]
    D --> E[Agent 2: fresh context, same worktree]
    E --> F[One consolidated review]
    F --> G[One verification gate]
    G --> H[One pull request and required CI]
    H --> I[After the merge: worktree removed if provably safe]
```

One task is delivered as before: no plan, no extra agents, no worktree.

## How tasks are grouped

| `--mode` | Grouping |
| --- | --- |
| `adaptive` (default) | The fewest pull requests that are safe. Urgent work, hard-to-roll-back or breaking changes, high-risk work beside unrelated work, a different deployment target, and diffs too large to review each get their own, with the reason shown in the plan. |
| `batch` | One pull request wherever possible. |
| `single` | One pull request per task. |
| `hotfix` | One pull request per urgent fix, together only with what it depends on. |
| `parent` | One parent issue and all its sub-issues: exactly one pull request. See below. |

There is no fixed limit on tasks or files. `--scope <domain>` takes only the tasks of one area; the rest are listed as out of scope, never dropped silently.

## Parent issues: one pull request

```text
/deliveryiq:deliver owner/repository#257
/deliveryiq:deliver owner/repository#257 --mode parent
```

An issue with sub-issues is delivered as one unit:

- **Discovery.** The hierarchy is read once, nested sub-issues included. If it cannot be read, the delivery stops and reports why. Children that are already closed as completed are listed, not redone. Duplicate, not-planned, blocked and informational issues are left out with the reason. Cycles and duplicate references are reported.
- **Questions first.** Unchecked task-list items become candidate acceptance criteria. Items that ask for a decision are put to you before planning.
- **Branches.** One integration branch, `feature/issue-<n>` by default (`--branch` changes it). An existing branch is reused. Independent children with separate files run in parallel worktrees on `task/<n>-<child>` branches and are merged into the integration branch as each one is verified. A child that depends on another starts after its prerequisite is merged.
- **Never split.** Anything that would normally get its own pull request (urgent, hard to roll back, several deployment targets, high risk beside low risk) is listed as a scope concern in the plan and the pull request. A parent too large to review as one change is flagged, and you decide whether to accept it or narrow it.
- **One pull request.** Its body has `Closes` for each completed child, `Closes` for the parent only when nothing of it is left open (otherwise `Part of`), and a traceability table of issues, status and criteria. A resumed run updates the same pull request and never opens a second one.
- **After the merge**, DeliveryIQ reads each issue back and tells you which are still open, for example after a merge outside the default branch, where closing keywords do not act. It never closes an issue itself.
- **Azure DevOps** parent work items work the same way: the hierarchy comes from one recursive query, and the pull request references `AB#<id>`.

`/deliveryiq:status` shows each child's stage: `pending`, `ready`, `implementing`, `verified`, `integrated`, then `delivered` once the pull request has merged.

## Fresh contexts, shared worktree

Each assignment goes to a new agent that receives a short brief (its tasks, criteria, likely files, and the results it builds on), commits each task separately, records a structured handoff and ends. The handoff is checked: commits and changed files are read from Git, and a "completed" claim with an unmet criterion, a failing check or uncommitted files is refused.

A fresh context does not need a fresh checkout, so agents take turns in one worktree under `.claude/worktrees/`. A second one is opened only when two assignments are independent, touch known and separate files, are large enough to be worth it, and disk and memory allow it.

## Disk use and cleanup

DeliveryIQ removes a worktree only when all of this holds: it created the worktree, nothing in it is uncommitted or unsaved, no open task contract still needs it, its commits are in the target branch (squash merges included), and no process is using it. It never forces a removal and never deletes a branch. Cleanup runs when the next batch starts, when a merged batch is recorded, and when you resume.

To look for yourself, from the repository:

```bash
node "<plugin>/scripts/worktree.mjs" status --sizes
node "<plugin>/scripts/worktree.mjs" sweep --dry-run
node "<plugin>/scripts/worktree.mjs" audit --folder <dir> --sizes
```

`audit` also classifies worktrees DeliveryIQ did not create. It never removes those.

## When something stops

- **Interrupted session, crash or rate limit**: nothing is lost. `/deliveryiq:resume` continues from the recorded state, including uncommitted work in the worktree.
- **A task fails**: it is retried with what was tried before, up to `batch.maxTaskAttempts`. The same failure twice without progress stops it earlier. Once blocked, `batch-state.mjs retry` gives it another try at most `batch.maxTaskRetries` (2) times; the lifetime attempt count is kept.
- **The PR merged into another branch**: record it with `batch-state.mjs landed <batch> --merged <sha> --into <branch>`.
- **A task is blocked**: tasks that need it are deferred, the rest continue, and the pull request and report list both.

## What you still approve

Grouping does not change who decides. In the default `autonomous` [permission mode](/hooks/pre-tool-use#permission-modes) commits, the push and the pull request need no confirmation. In `supervised` mode, without `--auto-pr` or a [standing authorization](/concepts/delivery-profiles#standing-authorization), you are asked before the push and pull request, and in `strict` mode also once per batch to allow local commits. Irreversible work still needs your approval, required CI always runs, and DeliveryIQ never merges by itself.

## Checks and progress

Each assignment runs targeted checks. The batch then runs `verification-registry.mjs run --required` once on the integrated branch, reusing fresh results. The broad final gate runs once per batch head only when assignments share modules; otherwise once, on the final PR head. Progress is reported from events (`delivery-events.mjs wait` runs in the background), not from a recurring poll.

## Measuring it

`batch-state.mjs metrics` (and `delivery-metrics.mjs report` for the whole delivery) reports durations, agents, retries, repeated checks, worktree sizes and tokens. It labels each number as measured, estimated or unavailable. Tokens are read from Claude Code's local session transcripts; when those are missing, the number is reported as unavailable. The context budgets are instructions to the agents and a check afterwards, because no hook can read a running agent's context size.

## Related

[`batch` and `worktrees` settings](/configuration/deliveryiq-json#batch-delivery-and-worktrees), [Workflow state](/architecture/workflow-state), [Scripts reference](/advanced/scripts-reference).
