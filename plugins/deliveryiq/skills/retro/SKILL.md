---
name: retro
description: Analyze a completed or blocked DeliveryIQ event ledger to identify workflow bottlenecks, recurring failures, missing repository instructions, and concrete improvements without changing product code.
argument-hint: "[workflow-id]"
context: fork
agent: deliveryiq:staff-reviewer
background: false
model: sonnet
effort: high
---

# Run an engineering retrospective

Read the workflow state, append-only event ledger, final diff/PR when available, and relevant CI/review outcomes.

Measure:

- node attempts and back-edges;
- stable failure signatures and time-consuming discovery;
- missing or stale repository commands/rules;
- review findings that earlier gates should have caught;
- test gaps, escaped regressions, and flaky checks;
- unnecessary tool calls/context load and avoidable serialization;
- security denials and human intervention points.

Return `Keep`, `Improve`, `Add`, and `Remove` sections. Every improvement must name:
- its layer (harness, loop, spec or graph, diagnosed in that order);
- its evidence and expected benefit;
- its owner and location;
- its verification method.

Propose a permanent rule or check only when its evidence shows recurrence or significant risk. Prefer replacing an obsolete rule to adding one. Do not automatically modify global skills, repository rules, CI, or policy; propose changes for approval.
