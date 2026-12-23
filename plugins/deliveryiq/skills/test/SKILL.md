---
name: test
description: Validate a change or investigate a failing check. Designs, adds and runs risk-based tests with repository-native tooling, reports actual results, attributes failures and refuses test weakening.
argument-hint: "[scope|changed-files|failing-check]"
model: sonnet
effort: high
deliveryiq-skill: 1
aliases: test-verify, verify-change
triggers: run the tests, verify, why is this failing, check the change, validate, add tests
inputs: changed files or failing check (optional)
prerequisites: repository checked out and trusted
outputs: checks run with real results, failure attribution (pre-existing or introduced), unresolved limitations
capabilities: read, edit, run-tests
verification: every reported pass was actually executed
stop-when: a check cannot run (report it as blocked, not passed)
follow-ups: bug-fix, implement, review
---

# Test the change

Test `$ARGUMENTS` under the [testing policy](../../references/testing.md) (test integrity and "prove a change once"), the [repository adapter](../../references/repository-adapter.md), the detected stack rule pack, and the [context manifest](../../references/context-manifest.md) when present. Scripts are in `${CLAUDE_SKILL_DIR}/../../scripts/`. `test-verify` was merged into this skill. Use [verify](../verify/SKILL.md) only for acceptance criteria that need the running application.

1. Map changed behavior and acceptance criteria to tests. `verification-registry.mjs affected --base <base>` lists the changed files, the required checks they affect, and targeted-test hints.
2. **Write tests only where they are missing.** When new tests must be designed or written, resolve the `test` route and delegate to its project agent, or `deliveryiq:test-engineer`, with the gaps to cover. It writes tests; it does not run the registry's checks. Cover success, boundary, negative, failure, authorization, concurrency/idempotency, compatibility and regression paths as the risk needs; use integration or contract tests at real boundaries and never mock the behavior being validated.
3. **Run the checks once:** `verification-registry.mjs run --required`. It re-runs only missing, stale, failed, skipped, blocked or unavailable checks and reports fresh passes as `reused`; `--all` forces every one. Use `run <id>` for a targeted check the registry does not require. A bug fix shows its regression test failing first (`run <id> --phase before-fix`). Results are bound to their evidence identity and go stale when it changes.
4. Judge with `verification-registry.mjs gate --stage per-head`. Report `passed`, `failed`, `skipped`, `unavailable` and `blocked` separately; an unavailable tool is a degraded result, a check that could not run is `blocked`, and neither is a pass. Attribute each failure as pre-existing (baseline) or introduced.
5. Investigate failures with a new hypothesis each time; a production defect goes back to `implement`.

Return exact commands, exit status, counts, reused versus run checks, skipped checks with justification, failure signatures, unresolved limitations, and `unit-test` plus `integration-test` evidence summaries.
