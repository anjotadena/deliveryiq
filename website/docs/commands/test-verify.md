---
sidebar_position: 35
title: /deliveryiq:test-verify
description: Validate a change or investigate a failing check.
---

# `/deliveryiq:test-verify`

## Purpose

Validate a change or investigate a failing check. A command alias of [`/deliveryiq:test`](/commands/test); [`/deliveryiq:verify`](/commands/verify) is used only for criteria that need the running application.

Other names: `verify-change`. Only the DeliveryIQ CLI's `skill` command resolves them; in Claude Code, type `/deliveryiq:test-verify`.

## Syntax

```text
/deliveryiq:test-verify [scope|failing-check]
```

## Inputs

changed files or failing check (optional).

## Prerequisites

repository checked out and trusted.

## What happens

Follows [`/deliveryiq:test`](/commands/test): targeted checks from `verification-registry.mjs affected`, then `run --required` once (fresh results are reused). A check that could not run is `blocked` with the reason, never `passed`. Each failure is attributed as pre-existing (baseline) or introduced, and unresolved limitations are listed.

## Outputs

checks run with real results, failure attribution (pre-existing or introduced), unresolved limitations.

## Verification and stop conditions

- Verified when: every reported pass was actually executed.
- Stops when: a check cannot run (report it as blocked, not passed).
- Follow-up skills: bug-fix, feature-implement, pr-review.

See [Contribution skills](https://github.com/anjotadena/deliveryiq/blob/main/docs/contribution-skills.md) for scopes, routing (`deliveryiq skill route`) and the CLI workflows.
