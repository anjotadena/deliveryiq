---
sidebar_position: 10
title: /deliveryiq:submit-pr
description: Commit, push, and create or update a pull request after quality gates pass, or package it locally with --prepare.
---

# `/deliveryiq:submit-pr`

## Purpose

Prepares, pushes, and creates or updates a pull request **only after DeliveryIQ's quality gates pass**, with safe Git handling, evidence-rich PR content, and explicit confirmation. With `--prepare` it packages the contribution locally and publishes nothing.

`/deliveryiq:pr-prepare` was merged into this command as `--prepare` in 0.11.0. The DeliveryIQ CLI's `skill` command still resolves `pr-prepare`, `prepare-pr` and `contribution-package`. Like before, the model never invokes this command on its own: you type it.

## Syntax

```text
/deliveryiq:submit-pr [base-branch] [--draft] [--prepare] [issue]
```

## Arguments

`[base-branch]` — optional target branch; defaults to the repository's default branch.

## Options

| Flag | Effect |
| --- | --- |
| `--draft` | Open the pull request as a draft. |
| `--prepare` | Package locally: focused diff, PR title and body listing only checks that ran, issue linkage, and commits only if you authorized them. Missing gates are stated, not refused. Never pushes or opens a PR. |

## Prerequisites

Requires a completed or submit-ready DeliveryIQ state; refuses to run if test, verify, or review gates have not passed.

## What happens

1. Checks graph state (`graph-state.mjs status --compact`) and refuses if `test`, `verify` or `review` has not passed.
2. Inspects status, branch, upstream, base, commits, the complete diff, generated files and possible secrets. Preserves unrelated changes; stages only task files.
3. Runs the final gate once on the final head: `verification-registry.mjs run --required --final`, then `gate --stage final`. Fresh evidence is reused, not re-run.
4. Drafts a conventional commit message and an evidence-rich PR body (for a batch, from `batch-state.mjs pr-body`), listing only checks that ran.
5. Proceeds directly in the default `autonomous` permission mode; in `supervised` or `strict` mode proceeds under `--auto-pr` or a standing authorization covering commit, push and PR, otherwise shows the plan and asks for explicit confirmation.
6. Commits only related files, pushes without force, creates or updates the PR with deterministic commands and the provider's CLI or MCP, then reads it back.
7. Inside a delivery, monitoring follows: skipped when the repository has no CI or `ci.monitor` is `"off"`, otherwise bounded by `ci.monitorTimeoutMinutes` and then paused.

## Agents used

None by default: the steps are deterministic commands. A routed `submit-pr` project agent is used when configured, and `deliveryiq:pr-engineer` only when the session cannot reach the provider itself.

## Files modified

None beyond the Git commit itself (task-scoped files already changed by earlier stages).

## External side effects

A Git push, and a GitHub (or Azure DevOps) pull-request create/update — always previewed and confirmed first, then read back to verify.

## Output

The PR URL, base/head, and head SHA, recorded as `pull-request` evidence.

## Examples

```text
/deliveryiq:submit-pr
```

```text
/deliveryiq:submit-pr main --draft
```

```text
/deliveryiq:submit-pr --prepare #42
```

## Common errors

- **Gates not passed** — refuses to submit if test/verify/review evidence is missing or stale.
- **Direct work on a protected/default branch** — refused; DeliveryIQ never works directly on `main`.

## Related commands

Follows [`/deliveryiq:review`](/commands/review); inside `deliver`, followed by the `monitor-pipeline` and `resolve-review-comments` graph nodes (see [Working with pull requests](/usage/pull-requests)). Never merges, self-approves, dismisses reviews, bypasses checks, or deletes branches.
