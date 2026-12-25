# Deliver workflow improvement backlog

Generated from [deliver-workflow-audit.json](deliver-workflow-audit.json). 18 tasks, 37 points (1, 2, 3 or 5; nothing at 8 or more). No external issue was created. Expected improvements are estimates.

## Phase 1 — Correctness and cheap wins (12 points)

Fix enforcement and budget defects; stop context growth

### DT-01 — Bind the independent-review credit to the latest review and the final code (P1, 2 points)

| Field | Detail |
| --- | --- |
| Findings | DW-01 |
| Objective | Close the stale localized-fix credit |
| Affected files | plugins/deliveryiq/scripts/task-contract.mjs; plugins/deliveryiq/tests/remediation.test.mjs |
| Proposed solution | completionBlockers uses the latest passing diff review; requires its fingerprint to equal the current one; localized credit only when no later review recorded needsIndependent. |
| Dependencies | none |
| Acceptance criteria | The sandbox sequence (localized fix, then [AllowAnonymous] change with self review) is refused; existing tests pass. |
| Verification commands | npm test |
| Expected improvement | Mandatory control enforced |
| Security considerations | Strengthens a control |

### DT-02 — Stop gate uses the graph's stage (P1, 1 points)

| Field | Detail |
| --- | --- |
| Findings | DW-03 |
| Objective | No early broad gate |
| Affected files | plugins/deliveryiq/scripts/hook-verify-gate.mjs; plugins/deliveryiq/tests/task-hooks.test.mjs |
| Proposed solution | Stage per-head while currentNode is before submit-pr, final from submit-pr; no graph means final. |
| Dependencies | none |
| Acceptance criteria | Claim at review with per-head pass and final gate never run: no block. Claim at submit-pr: block. |
| Verification commands | npm test |
| Expected improvement | One broad gate run fewer when it fires (35-38 min in ERP) |
| Security considerations | Completion still gated |

### DT-03 — Per-loop attempt accounting with profile-derived review budget (P1, 3 points)

| Field | Detail |
| --- | --- |
| Findings | DW-02 |
| Objective | Routine fixes never block the run |
| Affected files | plugins/deliveryiq/scripts/graph-state.mjs; plugins/deliveryiq/tests/graph-state.test.mjs |
| Proposed solution | attempts counted since the node last passed and keyed by back-edge cause; review limit from risk.profile; lifetime counts kept. |
| Dependencies | none |
| Acceptance criteria | Review fix + CI fix + comment fix completes without reset; a repeated signature still blocks. |
| Verification commands | npm test |
| Expected improvement | No manual resets on routine fixes |
| Security considerations | none |

### DT-04 — Record focused checks once per head (P1, 3 points)

| Field | Detail |
| --- | --- |
| Findings | DW-04 |
| Objective | One actor per check per head |
| Affected files | plugins/deliveryiq/skills/deliver/SKILL.md; plugins/deliveryiq/agents/implementer.md; plugins/deliveryiq/references/testing.md; plugins/deliveryiq/scripts/batch-state.mjs |
| Proposed solution | Claim briefs register each lane's focused check with --inputs; builders run it through verification-registry run <id>; deliver step 7 reuses it and drops the second targeted run. |
| Dependencies | none |
| Acceptance criteria | Sandbox batch: test node reports the lane checks as reused. |
| Verification commands | npm test; sandbox batch run |
| Expected improvement | 2-3 test runs per head to 1 |
| Security considerations | none |

### DT-07 — Compact graph-state output by default (P2, 1 points)

| Field | Detail |
| --- | --- |
| Findings | DW-06 |
| Objective | Stop main-context growth |
| Affected files | plugins/deliveryiq/scripts/graph-state.mjs; plugins/deliveryiq/tests/graph-state.test.mjs |
| Proposed solution | Print one-line result; --full prints the state. |
| Dependencies | none |
| Acceptance criteria | Happy path prints under 10 KB. |
| Verification commands | npm test |
| Expected improvement | Over 90% less graph output |
| Security considerations | none |

### DT-13 — Guard reads copy sources as reads (P2, 2 points)

| Field | Detail |
| --- | --- |
| Findings | DW-12 |
| Objective | No false positive on state reads |
| Affected files | plugins/deliveryiq/scripts/lib/command-intent.mjs; plugins/deliveryiq/tests/guard-hardening.test.mjs |
| Proposed solution | cp sources are read; mv sources stay written. |
| Dependencies | none |
| Acceptance criteria | cp of state.json allowed; mv and redirect blocked. |
| Verification commands | npm test |
| Expected improvement | No blocked reads or retries |
| Security considerations | Keeps protection of records |

## Phase 2 — Remove duplicated verification and review (16 points)

One recorded run per check per head; review after integration; event-driven waits

### DT-05 — Ordered stages for adapter final gates (P1, 3 points)

| Field | Detail |
| --- | --- |
| Findings | DW-04 |
| Objective | Cheap and previously failing stages first |
| Affected files | plugins/deliveryiq/scripts/verification-registry.mjs; plugins/deliveryiq/schemas/repository-adapter.schema.json; plugins/deliveryiq/scripts/scaffold-repo.mjs |
| Proposed solution | Optional qualityGates[].stages (ordered commands); run records the failing stage and starts there next time, then runs all stages. |
| Dependencies | none |
| Acceptance criteria | A gate failing on stage B runs B first on the next head and still runs every stage before passing. |
| Verification commands | npm test |
| Expected improvement | Failed gate runs shorten from 9-23 min to stage length |
| Security considerations | Full gate still required to pass |

### DT-06 — Review after the last integrate, one staff pass by default (P1, 2 points)

| Field | Detail |
| --- | --- |
| Findings | DW-05 |
| Objective | 1-2 review rounds |
| Affected files | plugins/deliveryiq/scripts/batch-state.mjs; plugins/deliveryiq/skills/review/SKILL.md |
| Proposed solution | review-plan refuses while an assignment is unintegrated; one staff pass unless above reviewPartitionLines; re-review fix range. |
| Dependencies | DT-01 |
| Acceptance criteria | review-plan errors before the last integrate; fixtures show one staff pass for a normal batch. |
| Verification commands | npm test |
| Expected improvement | Review and fix 147 to 70-90 min (E) |
| Security considerations | Security pass unchanged |

### DT-08 — One bookkeeping call per node transition (P2, 3 points)

| Field | Detail |
| --- | --- |
| Findings | DW-07 |
| Objective | Accurate ledger, fewer turns |
| Affected files | plugins/deliveryiq/scripts/graph-state.mjs; plugins/deliveryiq/skills/deliver/SKILL.md |
| Proposed solution | graph-state step <node> --evidence kind:result:summary ... completes and enters the next node; work scripts stamp node start. |
| Dependencies | DT-07 |
| Acceptance criteria | Sandbox run: one call per node; node durations match work events. |
| Verification commands | npm test |
| Expected improvement | 3-4 calls per node to 1; usable phase metrics |
| Security considerations | Evidence rules unchanged |

### DT-09 — Retry heavy-lock timeouts inside the registry (P2, 3 points)

| Field | Detail |
| --- | --- |
| Findings | DW-08 |
| Objective | Delete repo wrappers |
| Affected files | plugins/deliveryiq/scripts/verification-registry.mjs; plugins/deliveryiq/scripts/lib/heavy-lock.mjs; plugins/deliveryiq/references/heavy-jobs.md |
| Proposed solution | A lock wait timeout re-queues within the check timeout instead of recording failed; document plugin-root-relative calls. |
| Dependencies | none |
| Acceptance criteria | Fixture: a held lock then released yields a passed run, not failed. |
| Verification commands | npm test |
| Expected improvement | No version-patched wrappers |
| Security considerations | none |

### DT-10 — Background waits for CI and long runs (P2, 2 points)

| Field | Detail |
| --- | --- |
| Findings | DW-09 |
| Objective | No polling turns |
| Affected files | plugins/deliveryiq/skills/deliver/SKILL.md; plugins/deliveryiq/skills/submit-pr/SKILL.md; plugins/deliveryiq/agents/implementer.md |
| Proposed solution | Step 12 runs the provider's checks watch in the background; builders run long tests in the background and wait for completion. |
| Dependencies | none |
| Acceptance criteria | Skill text names the watch command; a sandbox PR wait uses at most two turns. |
| Verification commands | node scripts/validate-plugin.mjs |
| Expected improvement | Fewer coordinator turns while waiting |
| Security considerations | none |

### DT-11 — One plan-side challenge in Critical (P2, 2 points)

| Field | Detail |
| --- | --- |
| Findings | DW-10 |
| Objective | Remove the double challenger pass |
| Affected files | plugins/deliveryiq/skills/deliver/SKILL.md; plugins/deliveryiq/references/task-contract.md |
| Proposed solution | Critical: architect plans, then one challenger pass with the expert briefs reviews the plan and records plan-review; challenge node records that. |
| Dependencies | none |
| Acceptance criteria | deliver text has one challenger invocation for Critical. |
| Verification commands | node scripts/validate-plugin.mjs |
| Expected improvement | One opus agent and 10-20 min fewer per Critical run (E) |
| Security considerations | Independent plan review kept |

### DT-12 — doc-coauthoring has no own review inside deliver (P2, 1 points)

| Field | Detail |
| --- | --- |
| Findings | DW-11 |
| Objective | One review |
| Affected files | plugins/deliveryiq/skills/doc-coauthoring/SKILL.md; plugins/deliveryiq/skills/deliver/SKILL.md |
| Proposed solution | In-delivery mode: write, doc-intel check, no reviewer. |
| Dependencies | none |
| Acceptance criteria | Skill text states it; deliver passes it. |
| Verification commands | node website/scripts/check-docs.mjs |
| Expected improvement | One reviewer fewer per doc update |
| Security considerations | none |

## Phase 3 — Consolidate and measure (9 points)

One statement per rule; measured baseline

### DT-14 — Reuse the code fingerprint (P3, 2 points)

| Field | Detail |
| --- | --- |
| Findings | DW-13 |
| Objective | One fingerprint per code state |
| Affected files | plugins/deliveryiq/scripts/verification-registry.mjs |
| Proposed solution | Cache keyed by HEAD, index mtime and porcelain hash; fall back to full on any doubt. |
| Dependencies | none |
| Acceptance criteria | Happy path computes one full fingerprint per code state; tests pass. |
| Verification commands | npm test |
| Expected improvement | Seconds to a minute per run |
| Security considerations | Stale-evidence rules unchanged |

### DT-15 — One loop-limits table matched by a test (P3, 2 points)

| Field | Detail |
| --- | --- |
| Findings | DW-14 |
| Objective | No disagreeing limits |
| Affected files | plugins/deliveryiq/references/task-contract.md; plugins/deliveryiq/references/adaptive-delivery.md; plugins/deliveryiq/references/graph-contract.md; plugins/deliveryiq/tests/manifests.test.mjs |
| Proposed solution | Limits live in one table; others link; test compares with script constants; fix the back-edge sentence. |
| Dependencies | DT-03 |
| Acceptance criteria | Test fails when a documented limit differs from the code. |
| Verification commands | npm run check |
| Expected improvement | Maintenance |
| Security considerations | none |

### DT-16 — Split permission text out of task-contract.md (P3, 1 points)

| Field | Detail |
| --- | --- |
| Findings | DW-15 |
| Objective | Smaller default context |
| Affected files | plugins/deliveryiq/references/task-contract.md; plugins/deliveryiq/references/authorization-scope.md |
| Proposed solution | Move permission modes and standing authorization to their own reference read only in supervised or strict mode. |
| Dependencies | none |
| Acceptance criteria | Links resolve (validate); single path loads under 45 KB. |
| Verification commands | npm run validate |
| Expected improvement | About 2-3k tokens per run (E) |
| Security considerations | Rules unchanged |

### DT-17 — One PR definition (P3, 1 points)

| Field | Detail |
| --- | --- |
| Findings | DW-16 |
| Objective | Remove duplicate PR text |
| Affected files | plugins/deliveryiq/skills/deliver/SKILL.md; plugins/deliveryiq/skills/submit-pr/SKILL.md; plugins/deliveryiq/agents/pr-engineer.md |
| Proposed solution | deliver step 11 links submit-pr's steps; decide whether pr-engineer stays for standalone use. |
| Dependencies | none |
| Acceptance criteria | PR steps in one file. |
| Verification commands | npm run validate |
| Expected improvement | Maintenance |
| Security considerations | none |

### DT-18 — Measured baseline on 0.12+ with the plugin's parent mode (P2, 3 points)

| Field | Detail |
| --- | --- |
| Findings | DW-07, DW-08 |
| Objective | Evidence for the targets |
| Affected files | docs/audits/ |
| Proposed solution | With the owner's approval, run one ERP module through batch-state parent mode with DELIVERYIQ_HOOK_TIMING=1 after Phase 1; compare with the medians here. |
| Dependencies | DT-01, DT-02, DT-03, DT-04, DT-07 |
| Acceptance criteria | A report with measured phases, gate runs, review rounds, hook timing and tokens. |
| Verification commands | delivery-metrics.mjs report |
| Expected improvement | Replaces estimates with measurements |
| Security considerations | Real issue and PR need the owner's approval |
