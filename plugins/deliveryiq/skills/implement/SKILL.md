---
name: implement
description: Implement only an approved DeliveryIQ plan using detected repository patterns and stack-specific rules, with scoped changes and no unapproved architecture, dependency, migration, or API expansion.
argument-hint: "<approved-plan-reference>"
disable-model-invocation: true
model: sonnet
effort: high
---

# Implement an approved plan

Kept as a command alias. Implementation is step 6 (`implement`) of the [deliver skill](../deliver/SKILL.md), done by the routed project agent or `deliveryiq:implementer`, which carries the implementation rules.

For `$ARGUMENTS` outside a delivery run: require passing `approve` evidence, brief the builder as the [handoff contract](../../references/handoff-brief.md) describes, and on `PARTIAL` continue with a fresh builder at most 2 times, then follow the budget-exceeded procedure in [adaptive delivery](../../references/adaptive-delivery.md#profiles-and-budgets). If repository facts invalidate the plan, route to `fail-replan`.
