---
sidebar_position: 37
title: /deliveryiq:pr-prepare
description: Prepare a contribution for maintainer review.
---

# `/deliveryiq:pr-prepare`

## Purpose

Prepare a contribution for maintainer review. Produces a focused diff, commits where authorized, a PR title and body, issue linkage and a validation summary, without publishing. A command alias of the local part of [`/deliveryiq:submit-pr`](/commands/submit-pr).

Other names: `prepare-pr`, `contribution-package`. Only the DeliveryIQ CLI's `skill` command resolves them; in Claude Code, type `/deliveryiq:pr-prepare`.

## Syntax

```text
/deliveryiq:pr-prepare [base-branch] [issue]
```

## Inputs

base branch (optional), linked issue (optional).

## Prerequisites

test-verify and pr-review completed or their gaps stated.

## What happens

Runs the [`/deliveryiq:submit-pr`](/commands/submit-pr) steps up to the drafted commit message and PR body: a focused diff, the repository's PR template and commit conventions, commits only if you authorized them, and a body that lists only checks that ran. It never pushes or opens a PR; publishing is `submit-pr` with authorization naming the action and target.

## Outputs

focused diff summary, commits where authorized, PR title and body, issue linkage, validation summary with exact checks, remaining blockers.

## Verification and stop conditions

- Verified when: the PR body lists only checks that were executed.
- Stops when: package written locally; publishing needs the submit-pr skill and authorization.
- Follow-up skills: submit-pr.

See [Contribution skills](https://github.com/anjotadena/deliveryiq/blob/main/docs/contribution-skills.md) for scopes, routing (`deliveryiq skill route`) and the CLI workflows.
