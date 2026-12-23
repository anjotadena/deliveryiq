---
name: implement
description: Build a requested feature, satisfy defined acceptance criteria, or implement an approved DeliveryIQ plan, integrated with the existing architecture and verified against each criterion.
argument-hint: "<feature|acceptance-criteria|issue|approved-plan-reference>"
model: sonnet
effort: high
deliveryiq-skill: 1
aliases: feature-implement, implement-feature, add-feature
triggers: add, build, implement, support, export, new feature, acceptance criteria
inputs: feature description, issue or approved plan (required), acceptance criteria (derived when absent)
prerequisites: repository checked out; approved plan when the repository uses the delivery workflow
outputs: integrated implementation, tests, per-criterion verification
capabilities: read, search, edit, run-tests, git-local
verification: each acceptance criterion has evidence; repository-required checks run
stop-when: the change needs an unapproved dependency, schema migration or public API break; profile budget reached (adaptive-delivery budgets)
follow-ups: test, review, submit-pr
---

# Implement

Work: `$ARGUMENTS`. Respect the [authorization scope](../../references/authorization-scope.md). `feature-implement` was merged into this skill.

1. **Inside a `/deliveryiq:deliver` run** this is its step 6 (`implement`): follow the approved plan, done by the routed project agent or `deliveryiq:implementer`, which carries the implementation rules.
2. **Against an approved plan outside a run:** require passing `approve` evidence and brief the builder as the [handoff contract](../../references/handoff-brief.md) describes. On `PARTIAL`, continue with a fresh builder at most 2 times, then follow the budget-exceeded procedure in [adaptive delivery](../../references/adaptive-delivery.md#profiles-and-budgets). If repository facts invalidate the plan, route to `fail-replan`.
3. **A feature request without a plan:** write acceptance criteria if none exist, and inspect analogous code, architecture boundaries and public contracts. Make the smallest cohesive change using existing patterns; delegate a large one to `deliveryiq:implementer` with a [builder brief](../../references/handoff-brief.md).
4. Add tests with the behavior; never weaken one (testing policy). Do not add a dependency, migration or public API break without explicit approval.
5. Verify every acceptance criterion with `/deliveryiq:test` and report the evidence per criterion.
