---
sidebar_position: 9
title: /deliveryiq:review
description: Independent staff-engineering and security review of the complete diff.
---

# `/deliveryiq:review`

## Purpose

Runs independent staff-engineering **and** security reviews over the complete diff and affected consumers, then classifies findings and fixes only the blocking ones. This is the only review command; security review is a second, independent pass inside it when the diff is security-relevant.

`/deliveryiq:pr-review` was merged into this command in 0.11.0. The DeliveryIQ CLI's `skill` command still resolves `pr-review` and `review-pr`; in Claude Code, type `/deliveryiq:review`. Posting review comments on a remote PR needs authorization for that PR; otherwise the review is returned locally.

## Syntax

```text
/deliveryiq:review [base-branch|scope|pr-url|pr-number]
```

## Arguments

`[base-branch|scope|pr-url|pr-number]` — optional; defaults to reviewing the current change against its base branch.

## Options

None.

## Prerequisites

Most meaningful after implementation and verification, against a concrete diff.

## What happens

1. Briefs each reviewer with the exact commit range, the criteria, the other passes on the same range, and the reporting rules. Starts from the context manifest; resolves the `review` route, else `deliveryiq:staff-reviewer`.
2. Adds a separate `deliveryiq:security-reviewer` pass when the diff touches authentication, authorization or permissions, tenant or object isolation, money, secrets or cryptography, sensitive personal data, untrusted input parsing, dependencies, or a path or symbol that `task-contract.mjs reassess` flagged. Otherwise the staff pass covers security and the evidence says why.
3. Scales with the profile: a labeled self-review on the Fast path (upgraded when a sensitive path appears), one staff pass on Standard, staff and security passes on Critical.
4. Classifies every confirmed finding: `blocking-correctness`, `blocking-security`, `blocking-requirement`, `non-blocking` or `optional`, with severity (`Critical` to `Low`, at most five `Low`).
5. Fixes only blocking findings, each as a bounded correction with targeted re-verification, never a full pipeline restart. Non-blocking and optional findings are reported once and never looped on.
6. Re-review: after a failed independent review, a passing self re-review is enough when the fix touches no high-risk path or sensitive symbol (recorded as `localizedFix`); otherwise an independent re-review of the fix range. Review cycles are bounded by the profile budget.

## Agents used

The project's routed `review` agent (or `deliveryiq:staff-reviewer` by default) for the staff pass; `deliveryiq:security-reviewer`, independently, when the diff is security-relevant. Adapter `models.reviewer` sets their model.

## Files modified

None — review is read-only. Actionable findings route back to `implement`.

## External side effects

None.

## Output

A verdict, plus `code-review` and `security-review` evidence summaries. If no blocking findings exist, it says so explicitly rather than inventing issues.

## Examples

```text
/deliveryiq:review
```

```text
/deliveryiq:review main
```

## Common errors

- **Blocking finding** — blocks the graph; DeliveryIQ routes it back to `implement` as a bounded correction rather than proceeding to `submit-pr`.

## Related commands

Follows [`/deliveryiq:verify`](/commands/verify); followed by [`/deliveryiq:submit-pr`](/commands/submit-pr).
