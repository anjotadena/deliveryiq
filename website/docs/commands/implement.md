---
sidebar_position: 6
title: /deliveryiq:implement
description: Execute an approved DeliveryIQ plan.
---

# `/deliveryiq:implement`

## Purpose

A command alias kept for compatibility. Implementation is the `implement` step of [`/deliveryiq:deliver`](/commands/deliver), done by the routed project agent or [`deliveryiq:implementer`](/agents/implementer), which carries the implementation rules. Use this command only to run an already-approved plan outside a delivery run.

## Syntax

```text
/deliveryiq:implement <approved-plan-reference>
```

## Arguments

`<approved-plan-reference>` — a reference to the plan that already has passing `approve` evidence.

## Options

None.

## Prerequisites

Runs only after the DeliveryIQ `approve` node has passing approval evidence — it will not implement an unapproved plan.

## What happens

1. Requires passing `approve` evidence.
2. Briefs the routed `implement` agent or `deliveryiq:implementer` with the builder brief (goal, criteria, starting points, decisions, focused checks).
3. When the builder returns `PARTIAL`, continues with a fresh builder at most twice; then follows the budget-exceeded procedure (see [Delivery profiles](/concepts/delivery-profiles)).
4. Routes to `fail-replan` when repository facts invalidate the plan.

## Agents used

The project's routed `implement` agent, or `deliveryiq:implementer` by default.

## Files modified

Source and test files within the approved scope only.

## External side effects

None directly (Git commit/push happens later, in `submit-pr`).

## Output

Changed files, behavior, decisions, tests added, commands run, remaining risks, and a `change` evidence summary.

## Examples

```text
/deliveryiq:implement "approved plan for owner/repo#123"
```

## Common errors

- **Repository facts invalidate the plan** — implement stops and routes to `fail-replan` rather than improvising around a plan that no longer matches reality.

## Related commands

Follows [`/deliveryiq:plan`](/commands/plan) and human approval; followed by [`/deliveryiq:test`](/commands/test).
