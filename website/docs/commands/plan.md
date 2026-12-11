---
sidebar_position: 5
title: /deliveryiq:plan
description: Produce an approval-ready implementation DAG before any code changes.
---

# `/deliveryiq:plan`

## Purpose

Produces an approval-ready, repository-grounded implementation DAG with exact boundaries, stack rules, test strategy, risks, rollout, and rollback — **without editing code or changing dependencies**.

## Syntax

```text
/deliveryiq:plan <goal|issue>
```

## Arguments

`<goal|issue>` — the goal or issue reference to plan for.

## Options

None.

## Prerequisites

Most useful after `/deliveryiq:analyze` and `/deliveryiq:challenge`, so the plan is grounded in resolved requirements rather than open questions.

## What happens

1. Starts from the context manifest (if present), the testing policy, the repository adapter and the detected stack rules.
2. Plans small tasks inline; delegates a critical-risk plan to the routed `plan` agent or `deliveryiq:architect`, and validates the proposal against repository evidence.
3. Reviews the plan before approval as the task contract defines (independent for medium and high risk, labeled local review for low risk).
4. Prefers the smallest production-ready change; does not add abstractions or dependencies without current business need.

## Agents used

The project's routed `plan` agent, or `deliveryiq:architect` for a critical-risk plan.

## Files modified

None — planning never edits code.

## External side effects

None.

## Output

1. Objective, acceptance criteria, constraints, non-goals, and applicable `FR-`/`UC-` identifiers when specs exist;
2. evidence-backed current design and patterns to reuse;
3. an ordered change DAG with parallel-safe nodes explicitly marked;
4. exact modules/interfaces/data/configuration affected;
5. unit, integration/contract, E2E/runtime, regression, and negative tests;
6. security/privacy/authorization checks;
7. migration, compatibility, observability, rollout, and rollback;
8. risks and decisions requiring approval;
9. quality-gate commands discovered from the repository;
10. a concise approval summary.

## Examples

```text
/deliveryiq:plan owner/repo#123
```

## Common errors

- **Plan invalidated after approval** — if repository facts change materially after a plan is approved, `implement` stops and routes back to `plan` (`fail-replan`) rather than proceeding on stale assumptions.

## Related commands

Followed by human approval (the `approve` graph node), then [`/deliveryiq:implement`](/commands/implement).
