---
sidebar_position: 8
title: /deliveryiq:verify
description: Independently verify observable behavior against acceptance criteria.
---

# `/deliveryiq:verify`

## Purpose

Independently verifies implemented behavior against acceptance criteria in the **running application or executable environment**, producing an evidence matrix rather than relying only on tests.

## Syntax

```text
/deliveryiq:verify <acceptance-criteria|issue>
```

## Arguments

`<acceptance-criteria|issue>` — the approved acceptance criteria, or an issue reference to resolve them from.

## Options

None.

## Prerequisites

A build that can actually run. Independent from the implementer — does not treat passing unit tests alone as proof.

## What happens

Runs only for acceptance criteria marked `runtime: true`. With none, and a passing per-head gate, a delivery skips this node.

1. Reads the runtime criteria, the evidence contract, the context manifest and the repository adapter. Resolves the `verify` route, then delegates to the project agent or `deliveryiq:verification-engineer`.
2. Launches from the existing build when its evidence is fresh; builds again only when it is stale or missing, through the heavy-job lock.
3. Exercises each runtime criterion through its real boundary (browser, API, CLI, worker, device, desktop process, database or integration harness), covering happy and failure paths, permissions, persistence and user-visible states proportional to risk.
4. Captures reproducible evidence: commands, inputs, output or status, screenshots or artifact paths, timestamps and environment limitations.

## Agents used

The project's routed `verify` agent, or `deliveryiq:verification-engineer` by default. Never modifies code, configuration, fixtures, or data outside approved ephemeral test setup, and never uses production credentials or environments.

## Files modified

None, except ephemeral, approved test data.

## External side effects

None beyond exercising the application in a non-production environment.

## Output

An acceptance-criteria matrix with `PASS`, `FAIL`, or `BLOCKED` per criterion, plus one `acceptance` evidence summary and stable failure signatures for anything that fails.

## Examples

```text
/deliveryiq:verify "refund cannot exceed the original payment amount"
```

## Common errors

- **`BLOCKED`** — the environment couldn't be built/launched or a dependency is missing; this is reported as a blocker, not silently skipped.

## Related commands

Follows [`/deliveryiq:test`](/commands/test); followed by [`/deliveryiq:review`](/commands/review).
