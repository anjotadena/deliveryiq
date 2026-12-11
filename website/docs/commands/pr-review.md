---
sidebar_position: 36
title: /deliveryiq:pr-review
description: Review a diff or pull request and report prioritized, actionable findings with file references, evidence, impact and a suggested resolution.
---

# `/deliveryiq:pr-review`

## Purpose

Review a diff or pull request and report prioritized, actionable findings with file references, evidence, impact and a suggested resolution. A command alias of [`/deliveryiq:review`](/commands/review).

Other names: `review-pr`. Only the DeliveryIQ CLI's `skill` command resolves them; in Claude Code, type `/deliveryiq:pr-review`.

## Syntax

```text
/deliveryiq:pr-review [pr-url|pr-number|base-branch]
```

## Inputs

PR reference or branch (optional, default current diff).

## Prerequisites

diff readable.

## What happens

Follows [`/deliveryiq:review`](/commands/review): staff pass, a security pass when the diff is security-relevant, findings classified as blocking (correctness, security, requirement), non-blocking or optional, with severity and `file:line`. Posting review comments on a remote PR needs authorization for that PR; otherwise the review is returned locally. If nothing blocks, it says so without inventing findings.

## Outputs

findings by severity with file:line, evidence, impact, suggested resolution; verdict.

## Verification and stop conditions

- Verified when: each finding was checked against the code and is introduced or exposed by the change.
- Stops when: verdict given.
- Follow-up skills: bug-fix, feature-implement, pr-prepare.

See [Contribution skills](https://github.com/anjotadena/deliveryiq/blob/main/docs/contribution-skills.md) for scopes, routing (`deliveryiq skill route`) and the CLI workflows.
