---
sidebar_position: 7
title: /deliveryiq:test
description: Add and run risk-based unit, integration, contract, and regression tests.
---

# `/deliveryiq:test`

## Purpose

Designs, adds, and runs risk-based unit, integration, contract, and regression tests using repository-native tooling — while refusing to weaken tests and recording reproducible evidence.

## Syntax

```text
/deliveryiq:test [scope|changed-files]
```

## Arguments

`[scope|changed-files]` — optional; defaults to the current change scope when omitted.

## Options

None.

## Prerequisites

Most useful after `/deliveryiq:implement`, against a concrete diff.

## What happens

1. Maps changed behavior and acceptance criteria to tests. `verification-registry.mjs affected` lists the changed files, the required checks they affect, and targeted-test hints.
2. Writes tests only where they are missing: the routed `test` agent or `deliveryiq:test-engineer` designs and writes them (success, boundary, negative, failure, authorization, concurrency, compatibility and regression paths as the risk needs), using integration or contract tests at real boundaries.
3. Runs the checks once with `verification-registry.mjs run --required`: only missing, stale, failed, skipped, blocked or unavailable checks run; a fresh pass is reported as `reused`. `--all` forces every check. A bug fix shows its regression test failing first.
4. Judges with `gate --stage per-head`, reporting passed, failed, skipped, unavailable and blocked separately.
5. Investigates failures; it never deletes, skips, relaxes, over-mocks, snapshot-blesses, or lowers coverage to pass. The broad suite runs once, in the final gate on the final PR head.

## Agents used

The project's routed `test` agent, or `deliveryiq:test-engineer`, only when tests must be written. It may edit test files and test-only fixtures or configuration, never production code, and does not run the registry's checks.

## Files modified

Test files and test fixtures/configuration within the assigned scope.

## External side effects

None.

## Output

Exact commands, exit status, test counts, coverage delta when available, skipped checks with justification, failure signatures, and `unit-test` plus `integration-test` evidence summaries.

## Examples

```text
/deliveryiq:test
```

```text
/deliveryiq:test src/payments/
```

## Common errors

- **A test failure reveals a production defect** — the test agent reports it with a stable failure signature and routes it back to `implement` rather than editing production code itself.

## Related commands

Follows [`/deliveryiq:implement`](/commands/implement); followed by [`/deliveryiq:verify`](/commands/verify).
