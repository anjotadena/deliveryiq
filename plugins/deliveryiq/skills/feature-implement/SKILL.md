---
name: feature-implement
description: Build a requested feature or satisfy defined acceptance criteria, integrated with the existing architecture and verified against each criterion.
argument-hint: "<feature|acceptance-criteria|issue>"
model: sonnet
effort: high
deliveryiq-skill: 1
aliases: implement-feature, add-feature
triggers: add, build, implement, support, export, new feature, acceptance criteria
inputs: feature description or issue (required), acceptance criteria (derived when absent)
prerequisites: repository checked out; approved plan when the repository uses the delivery workflow
outputs: integrated implementation, tests, per-criterion verification
capabilities: read, search, edit, run-tests, git-local
verification: each acceptance criterion has evidence; repository-required checks run
stop-when: the change needs an unapproved dependency, schema migration or public API break; profile budget reached (adaptive-delivery budgets)
follow-ups: test-verify, pr-review, pr-prepare
---

# Feature implementation

Feature: `$ARGUMENTS`. Respect the [authorization scope](../../references/authorization-scope.md).

1. Write acceptance criteria if none exist, and inspect analogous code, architecture boundaries and public contracts.
2. Inside a `/deliveryiq:deliver` run this is its `implement` step: follow the approved plan. Otherwise make the smallest cohesive change using existing patterns; delegate a large one to `deliveryiq:implementer` with a [builder brief](../../references/handoff-brief.md).
3. Add tests with the behavior; never weaken one (testing policy). Do not add a dependency, migration or public API break without explicit approval.
4. Verify every acceptance criterion with `/deliveryiq:test` and report the evidence per criterion.
