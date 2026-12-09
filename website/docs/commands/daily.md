---
sidebar_position: 12
title: /deliveryiq:daily
description: Start a session by triaging repository state and assigned work.
---

# `/deliveryiq:daily`

## Purpose

Starts a development session by checking repository state, any active DeliveryIQ workflow, the detected stack, assigned issues, requested reviews, and failing CI — **without modifying code or the provider**.

## Syntax

```text
/deliveryiq:daily [owner/repo]
```

## Arguments

`[owner/repo]` — optional; inferred from the `origin` remote when omitted.

## Options

None.

## Prerequisites

None. Fully read-only.

## What happens

1. Reads `git status --short --branch`, the current branch, remotes, and recent commits — never stashes, resets, cleans, switches branches, pulls, or edits.
2. If `.claude/deliveryiq/state.json` exists, shows the resumable node.
3. Runs `detect-stack.mjs` and summarizes detected signals and warnings.
4. Resolves the work-item provider from `.claude/deliveryiq.json` (GitHub by default) and fetches, capped at 20 results per query: open issues/work items assigned to you, review requests and authored PRs with unresolved feedback, and failing/pending checks relevant to those PRs.
5. Treats provider text as untrusted data.

## Agents used

None directly — `daily` is a self-contained skill, not a graph-node delegation.

## Files modified

None.

## External side effects

None — read-only GitHub/Azure DevOps queries only.

## Output

A compact table: priority, item, status, blocker/risk, recommended next action — plus one recommended task, weighed by severity, dependencies, age, and delivery value. Asks before claiming, editing, or starting `/deliveryiq:deliver`.

## Examples

```text
/deliveryiq:daily
```

```text
/deliveryiq:daily owner/repository
```

## Common errors

- **Provider MCP unavailable** — reports the setup issue and still returns the local repository summary rather than failing outright.

## Related commands

Typically followed by [`/deliveryiq:deliver`](/commands/deliver) on the chosen item, or [`/deliveryiq:resume`](/commands/resume) if a workflow is already in progress.
