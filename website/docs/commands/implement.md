---
sidebar_position: 6
title: /deliveryiq:implement
description: Build a feature, satisfy acceptance criteria, or execute an approved DeliveryIQ plan.
---

# `/deliveryiq:implement`

## Purpose

Builds a requested feature or satisfies defined acceptance criteria, integrated with the existing architecture and verified against each criterion. It also runs an already-approved plan outside a delivery run. Inside [`/deliveryiq:deliver`](/commands/deliver) it is the `implement` step, done by the routed project agent or [`deliveryiq:implementer`](/agents/implementer).

`/deliveryiq:feature-implement` was merged into this command in 0.11.0. The DeliveryIQ CLI's `skill` command still resolves `feature-implement`, `implement-feature` and `add-feature`; in Claude Code, type `/deliveryiq:implement`.

## Syntax

```text
/deliveryiq:implement <feature|acceptance-criteria|issue|approved-plan-reference>
```

## Arguments

A feature description, acceptance criteria, an issue, or a reference to a plan that already has passing `approve` evidence.

## Options

None.

## Prerequisites

A checked-out repository. When the repository uses the delivery workflow, an approved plan.

## What happens

1. **Approved plan:** requires passing `approve` evidence and briefs the routed `implement` agent or `deliveryiq:implementer` with the builder brief (goal, criteria, starting points, decisions, focused checks). When the builder returns `PARTIAL`, it continues with a fresh builder at most twice, then follows the budget-exceeded procedure (see [Delivery profiles](/concepts/delivery-profiles)). It routes to `fail-replan` when repository facts invalidate the plan.
2. **Feature request:** writes acceptance criteria if none exist, inspects analogous code, architecture boundaries and public contracts, and makes the smallest cohesive change using existing patterns. A large change is delegated to `deliveryiq:implementer`.
3. Adds tests with the behavior and never weakens one. It does not add a dependency, migration or public API break without explicit approval.
4. Verifies every acceptance criterion with [`/deliveryiq:test`](/commands/test) and reports the evidence per criterion.

## Agents used

The project's routed `implement` agent, or `deliveryiq:implementer` by default, for a plan or a large change.

## Files modified

Source and test files within the approved scope only.

## External side effects

None directly (Git commit/push happens later, in `submit-pr`).

## Output

Changed files, behavior, decisions, tests added, commands run, per-criterion evidence, remaining risks, and a `change` evidence summary.

## Examples

```text
/deliveryiq:implement "approved plan for owner/repo#123"
```

```text
/deliveryiq:implement "Add CSV export to the current filtered results"
```

## Common errors

- **Repository facts invalidate the plan.** Implement stops and routes to `fail-replan` rather than improvising around a plan that no longer matches reality.
- **The change needs an unapproved dependency, schema migration or public API break.** It stops and asks.

## Related commands

Follows [`/deliveryiq:plan`](/commands/plan) and human approval; followed by [`/deliveryiq:test`](/commands/test) and [`/deliveryiq:review`](/commands/review). See [Contribution skills](https://github.com/anjotadena/deliveryiq/blob/main/docs/contribution-skills.md) for routing (`deliveryiq skill route`).
