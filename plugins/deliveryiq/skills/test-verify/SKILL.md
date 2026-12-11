---
name: test-verify
description: Validate a change or investigate a failing check. Runs the appropriate checks, reports actual results, attributes failures, and states unresolved limitations.
argument-hint: "[scope|failing-check]"
model: sonnet
effort: high
deliveryiq-skill: 1
aliases: verify-change
triggers: run the tests, verify, why is this failing, check the change, validate
inputs: changed files or failing check (optional)
prerequisites: repository checked out and trusted
outputs: checks run with real results, failure attribution (pre-existing or introduced), unresolved limitations
capabilities: read, run-tests
verification: every reported pass was actually executed
stop-when: a check cannot run (report it as blocked, not passed)
follow-ups: bug-fix, feature-implement, pr-review
---

# Test and verify

Alias of the [test skill](../test/SKILL.md) for `$ARGUMENTS`. Use [verify](../verify/SKILL.md) only for acceptance criteria that need the running application.

A check that could not run is `blocked` with the reason, never `passed`. Attribute each failure as pre-existing (shown on the baseline) or introduced, and list unresolved limitations.
