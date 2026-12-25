# Deliver workflow re-audit backlog (0.13.0)

Generated from [deliver-workflow-reaudit.json](deliver-workflow-reaudit.json). 9 tasks, 15 points. Supersedes the open part of [deliver-improvement-backlog.md](deliver-improvement-backlog.md); DT-18 is RT-09. No external issue was created.

## Phase 1 — Before anyone installs 0.13.0 (4 points)

Close the guard regression and the two gate-correctness defects.

### RT-01 — Make the copy rule fail closed (P0, 2 points)

| Field | Detail |
| --- | --- |
| Findings | RA-01 |
| Affected files | plugins/deliveryiq/scripts/lib/command-intent.mjs; plugins/deliveryiq/tests/permission-hooks.test.mjs |
| Acceptance criteria | The 11 write forms of guard-run.mjs are denied; the 2 read-only copies are allowed; one test per form. |
| Verification | npm test; node docs/audits/tools/deliver-reaudit-probes/guard-run.mjs plugins/deliveryiq |

### RT-02 — No localized-fix credit without a changed file (P1, 1 points)

| Field | Detail |
| --- | --- |
| Findings | RA-02 |
| Affected files | plugins/deliveryiq/scripts/task-contract.mjs; plugins/deliveryiq/tests/remediation.test.mjs |
| Acceptance criteria | review-run.mjs completion is refused; existing review tests pass. |
| Verification | npm test |

### RT-03 — Staged gates run in declared order (P1, 1 points)

| Field | Detail |
| --- | --- |
| Findings | RA-03, RA-09 |
| Affected files | plugins/deliveryiq/scripts/verification-registry.mjs; plugins/deliveryiq/schemas/repository-adapter.schema.json; plugins/deliveryiq/references/repository-adapter.md; plugins/deliveryiq/tests/verification-registry.test.mjs |
| Acceptance criteria | stage-run.mjs passes on run 2; modifiedTree covers the first stage. |
| Verification | npm test |

## Phase 2 — Finish what 0.13.0 started (5 points)

Recovery, timing and reuse behave as documented.

### RT-04 — Allow a reset of a lifetime-exhausted node (P2, 1 points)

| Field | Detail |
| --- | --- |
| Findings | RA-04 |
| Affected files | plugins/deliveryiq/scripts/graph-state.mjs; packages/cli/src/runtime/graph.mjs; plugins/deliveryiq/tests/graph-state.test.mjs |
| Acceptance criteria | lifetime-run.mjs recovers; CLI parity test covers it. |
| Verification | npm run check |

### RT-05 — Stamp node start when the work starts (P2, 2 points)

| Field | Detail |
| --- | --- |
| Findings | RA-05 |
| Affected files | plugins/deliveryiq/skills/deliver/SKILL.md; plugins/deliveryiq/scripts/verification-registry.mjs; plugins/deliveryiq/scripts/batch-state.mjs |
| Acceptance criteria | A sandbox run with 4 s of work per node reports about 4 s per node. |
| Verification | npm test |

### RT-06 — Make focused-check reuse real or stop promising it (P2, 2 points)

| Field | Detail |
| --- | --- |
| Findings | RA-06 |
| Affected files | plugins/deliveryiq/agents/implementer.md; plugins/deliveryiq/skills/deliver/SKILL.md; plugins/deliveryiq/scripts/verification-registry.mjs |
| Acceptance criteria | reuse-run.mjs shows nothing re-run after the builder's run, or the brief names the required ids. |
| Verification | npm test |

## Phase 3 — Polish and measure (6 points)

Small cost items, then the measured baseline the efficiency targets need.

### RT-07 — step validates before it mutates (P3, 1 points)

| Field | Detail |
| --- | --- |
| Findings | RA-08 |
| Affected files | plugins/deliveryiq/scripts/graph-state.mjs |
| Acceptance criteria | A malformed step leaves the node unchanged. |
| Verification | npm test |

### RT-08 — Fingerprint reuse across processes (P3, 2 points)

| Field | Detail |
| --- | --- |
| Findings | RA-07 |
| Affected files | plugins/deliveryiq/scripts/verification-registry.mjs |
| Acceptance criteria | A second process on unchanged code skips write-tree; subdirectory-root test. |
| Verification | npm test; fp-bench.mjs |

### RT-09 — Install the fixed release and measure one real delivery (DT-18) (P2, 3 points)

| Field | Detail |
| --- | --- |
| Findings | DW-05, DW-08, DW-09, DW-10 |
| Affected files | none |
| Acceptance criteria | One module delivered on the fixed release with wall, busy, gate and review-round metrics comparable to the baseline's runs. |
| Verification | delivery-metrics.mjs report; batch-state.mjs metrics. Needs the owner's approval of a real issue and PR. |
