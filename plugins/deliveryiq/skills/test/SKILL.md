---
name: test
description: Design, add, and run risk-based unit, integration, contract, and regression tests using repository-native tooling, while refusing test weakening and recording reproducible evidence.
argument-hint: "[scope|changed-files]"
model: sonnet
effort: high
---

# Test the change

Test `$ARGUMENTS` under the [testing policy](../../references/testing.md) (test integrity and "prove a change once"), the [repository adapter](../../references/repository-adapter.md), the detected stack rule pack, and the [context manifest](../../references/context-manifest.md) when present. Scripts are in `${CLAUDE_SKILL_DIR}/../../scripts/`.

1. Map changed behavior and acceptance criteria to tests. `verification-registry.mjs affected --base <base>` lists the changed files, the required checks they affect, and targeted-test hints.
2. **Write tests only where they are missing.** When new tests must be designed or written, resolve the `test` route and delegate to its project agent, or `deliveryiq:test-engineer`, with the gaps to cover. It writes tests; it does not run the registry's checks. Cover success, boundary, negative, failure, authorization, concurrency/idempotency, compatibility and regression paths as the risk needs; use integration or contract tests at real boundaries and never mock the behavior being validated.
3. **Run the checks once:** `verification-registry.mjs run --required`. It re-runs only missing, stale, failed, skipped, blocked or unavailable checks and reports fresh passes as `reused`; `--all` forces every one. Use `run <id>` for a targeted check the registry does not require. A bug fix shows its regression test failing first (`run <id> --phase before-fix`). Results are bound to their evidence identity and go stale when it changes.
4. Judge with `verification-registry.mjs gate --stage per-head`. Report `passed`, `failed`, `skipped`, `unavailable` and `blocked` separately; an unavailable tool is a degraded result, a check that could not run is `blocked`, and neither is a pass. Attribute each failure as pre-existing (baseline) or introduced.
5. Investigate failures with a new hypothesis each time; a production defect goes back to `implement`.

Return exact commands, exit status, counts, reused versus run checks, skipped checks with justification, failure signatures, and `unit-test` plus `integration-test` evidence summaries.
