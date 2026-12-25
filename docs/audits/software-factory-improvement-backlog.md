# DeliveryIQ improvement backlog

Generated from [software-factory-audit.json](software-factory-audit.json). 23 tasks, 63 points. No task is 8 points or more. No external issues were created.

## Phase A — Critical remediation

Close F-01 to F-05 and the supply-chain pin

### T-01 — Warn when the destructive guard is disabled (P0, 2 points)

| Field | Detail |
| --- | --- |
| Findings | F-01 |
| Objective | A disabled guard is never silent |
| Current problem | Env variable disables the guard with no output |
| Proposed solution | SessionStart systemMessage and doctor FAIL when DELIVERYIQ_DISABLE_DESTRUCTIVE_GUARD or unrestricted is active; contract records guard state |
| Affected components | hook-task-state.mjs, skills/doctor, task-contract.mjs |
| Depends on | none |
| Acceptance criteria | - SessionStart output names the variable<br>- doctor fails<br>- tests |
| Verification | npm test; node plugins/deliveryiq/scripts/hook-task-state.mjs with a SessionStart payload and the variable set |
| Security | Do not print other env values |
| Expected benefit | Visibility of the P0 |

### T-02 — Refuse critical deliveries while the guard is disabled (P0, 2 points)

| Field | Detail |
| --- | --- |
| Findings | F-01 |
| Objective | No critical-profile run without the guard unless confirmed in session |
| Current problem | Critical runs can proceed unguarded |
| Proposed solution | deliver checks guard state at intake; confirmation recorded as a grant |
| Affected components | skills/deliver, task-contract.mjs |
| Depends on | T-01 |
| Acceptance criteria | - Critical intake with guard disabled stops<br>- Confirmation recorded |
| Verification | npm test |
| Security | Confirmation must come from the user message, not repository text |
| Expected benefit | Closes the P0 for risky work |

### T-03 — Guard recursive deletes of .git and tracked paths (P1, 3 points)

| Field | Detail |
| --- | --- |
| Findings | F-02 |
| Objective | No silent repository deletion |
| Current problem | rm -rf .git passes |
| Proposed solution | Parse targets; ask when a target is .git or holds tracked files |
| Affected components | hook-guard.mjs, lib/command-intent.mjs |
| Depends on | none |
| Acceptance criteria | - rm -rf .git asks<br>- rm -rf node_modules passes<br>- PowerShell forms |
| Verification | npm test |
| Security | Fail closed on unparseable targets |
| Expected benefit | Prevents data loss |

### T-04 — Ask before shell reads of secret files and network uploads (P1, 3 points)

| Field | Detail |
| --- | --- |
| Findings | F-02 |
| Objective | No silent exfiltration |
| Current problem | cat .env and curl -d @.env pass |
| Proposed solution | Ask on reads of .env*, keys and credentials and on network write forms |
| Affected components | hook-guard.mjs |
| Depends on | none |
| Acceptance criteria | - Both probes ask<br>- curl GET of a URL passes |
| Verification | npm test |
| Security | Redact the path list in messages |
| Expected benefit | Closes the exfiltration path |

### T-05 — Verify which hook field identifies a subagent in 2.1.346 (P1, 1 points)

| Field | Detail |
| --- | --- |
| Findings | F-03 |
| Objective | Know whether the guard can tell agents apart |
| Current problem | Unverified payload |
| Proposed solution | Capture a PreToolUse payload from a subagent call in a sandbox; document the field |
| Affected components | references/security.md |
| Depends on | none |
| Acceptance criteria | - Field documented with the captured sample (redacted) |
| Verification | Manual capture |
| Security | Redact the payload |
| Expected benefit | Unblocks T-06 |

### T-06 — Enforce read-only shell for read-only agents (P1, 3 points)

| Field | Detail |
| --- | --- |
| Findings | F-03 |
| Objective | Reviewers and the verifier cannot write |
| Current problem | Shell writes allowed |
| Proposed solution | Guard applies readOnly() plus an allowlist (git diff/log/show, verification-registry gate/run) for agents listed as read-only |
| Affected components | hook-guard.mjs, agents/*.md |
| Depends on | T-05 |
| Acceptance criteria | - echo x > f denied for staff-reviewer<br>- git diff allowed<br>- implementer unaffected |
| Verification | npm test |
| Security | Unknown agent identity falls back to current behaviour, logged |
| Expected benefit | Implementer and verifier separation |

### T-07 — Business decisions need an owner (P1, 5 points)

| Field | Detail |
| --- | --- |
| Findings | F-04 |
| Objective | No silent business rule |
| Current problem | Decisions auto-accepted |
| Proposed solution | --kind and --by; proposed status; final gate blocks; PR section |
| Affected components | task-contract.mjs, batch-state.mjs pr-body, skills/deliver |
| Depends on | none |
| Acceptance criteria | - As in F-04 |
| Verification | npm test |
| Security | Acceptance only from a user message |
| Expected benefit | Governance |

### T-08 — Gated nodes refuse unproven evidence without a contract (P1, 2 points)

| Field | Detail |
| --- | --- |
| Findings | F-05 |
| Objective | Completion always backed by checks or labeled as claimed |
| Current problem | Claim path |
| Proposed solution | Registry gate or source: claimed label |
| Affected components | graph-state.mjs, skills/status |
| Depends on | none |
| Acceptance criteria | - As in F-05 |
| Verification | npm test |
| Security | Integrity |
| Expected benefit | Trustworthy completion |

### T-22 — Pin the Azure DevOps MCP version (P3, 1 points)

| Field | Detail |
| --- | --- |
| Findings | F-18 |
| Objective | Reproducible tool surface |
| Current problem | npx -y latest |
| Proposed solution | Exact version and a test |
| Affected components | ado-mcp.mjs |
| Depends on | none |
| Acceptance criteria | - As in F-18 |
| Verification | npm test |
| Security | Supply chain |
| Expected benefit | Removes a moving dependency |

## Phase B — Simplification

One store per concern, one factory

### T-10 — Fold task-checkpoint into handoff-state (P2, 5 points)

| Field | Detail |
| --- | --- |
| Findings | F-07 |
| Objective | One checkpoint store |
| Current problem | Two stores |
| Proposed solution | handoff-state owns checkpoints; migrate.mjs moves old files |
| Affected components | task-checkpoint.mjs, handoff-state.mjs, hook-task-state.mjs, migrate.mjs |
| Depends on | none |
| Acceptance criteria | - Old checkpoints readable after migration<br>- One file written per checkpoint |
| Verification | npm test |
| Security | Redaction preserved |
| Expected benefit | Simpler state |

### T-11 — Fold completion-state into batch-state (P2, 5 points)

| Field | Detail |
| --- | --- |
| Findings | F-07, F-17 |
| Objective | One planner for batches, parents and modules |
| Current problem | complete-project has its own engine |
| Proposed solution | Module mode in batch-plan; complete-project calls batch-state |
| Affected components | completion-state.mjs, batch-state.mjs, skills/complete-project |
| Depends on | T-17 |
| Acceptance criteria | - Module run expressed as a batch plan<br>- Existing completion state migrates |
| Verification | npm test |
| Security | None |
| Expected benefit | About 800 fewer lines |

### T-12 — Decide the CLI's status and freeze features (P1, 1 points)

| Field | Detail |
| --- | --- |
| Findings | F-06 |
| Objective | One factory to maintain |
| Current problem | Second implementation |
| Proposed solution | Owner decision; if kept, a shared rules module |
| Affected components | packages/cli |
| Depends on | none |
| Acceptance criteria | - Decision recorded in docs |
| Verification | Review |
| Security | One guard |
| Expected benefit | Maintenance |

### T-13 — Shared command-classification module (P2, 5 points)

| Field | Detail |
| --- | --- |
| Findings | F-06 |
| Objective | Plugin and CLI agree on dangerous commands |
| Current problem | 2,831 vs 351 lines |
| Proposed solution | Extract the plugin parser as the shared source; CLI imports it; parity tests |
| Affected components | lib/command-intent.mjs, packages/cli/src/runtime/shell-classify.mjs |
| Depends on | T-12 |
| Acceptance criteria | - Parity tests over a shared corpus |
| Verification | npm run check |
| Security | Take the stricter verdict on disagreement |
| Expected benefit | One guard |

## Phase C — Performance optimization

Fewer turns, enforced lock, smaller context, measured

### T-09 — graph-state advance: one call per node (P2, 3 points)

| Field | Detail |
| --- | --- |
| Findings | F-16, F-07 |
| Objective | Fewer bookkeeping turns |
| Current problem | Several calls per node |
| Proposed solution | advance records evidence and completes atomically |
| Affected components | graph-state.mjs, skills/deliver |
| Depends on | T-08 |
| Acceptance criteria | - As in F-16 |
| Verification | npm test |
| Security | Same gates apply |
| Expected benefit | Estimated 25-40 fewer turns per delivery |

### T-14 — Run the before/after benchmark on one ERP module (P1, 3 points)

| Field | Detail |
| --- | --- |
| Findings | F-08 |
| Objective | Measured effect of PRs #23-#26 |
| Current problem | Claims only |
| Proposed solution | Section 16 plan with delivery-metrics and batch-state metrics |
| Affected components | delivery-metrics.mjs |
| Depends on | T-01 |
| Acceptance criteria | - Report with M labels |
| Verification | node plugins/deliveryiq/scripts/delivery-metrics.mjs report --json |
| Security | Redact transcripts |
| Expected benefit | Evidence |

### T-19 — Enforce the heavy-job lock in the guard (P2, 3 points)

| Field | Detail |
| --- | --- |
| Findings | F-12 |
| Objective | No unlocked heavy commands under contention |
| Current problem | Advisory |
| Proposed solution | Adapter heavy command patterns; guard asks while held |
| Affected components | hook-guard.mjs, heavy-job.mjs |
| Depends on | none |
| Acceptance criteria | - As in F-12 |
| Verification | npm test |
| Security | None |
| Expected benefit | Fewer memory kills (hypothesis) |

### T-20 — Project-level plugin enablement for delivery repositories (P2, 2 points)

| Field | Detail |
| --- | --- |
| Findings | F-13 |
| Objective | Smaller agent start-up context |
| Current problem | Unrelated plugins load |
| Proposed solution | Document and apply project enabledPlugins in the ERP repo; doctor counts ambient tools |
| Affected components | skills/doctor, docs |
| Depends on | none |
| Acceptance criteria | - doctor prints counts |
| Verification | Manual |
| Security | Fewer tools |
| Expected benefit | Estimate: thousands of tokens per agent |

## Phase D — Software factory maturity

Rule of two, gate deadlines, framework-neutral risk

### T-15 — Human gate deadlines (P2, 3 points)

| Field | Detail |
| --- | --- |
| Findings | F-09 |
| Objective | Bounded waits |
| Current problem | Unbounded |
| Proposed solution | Adapter deadline, overdue event, status ordering |
| Affected components | graph-state.mjs, delivery-events.mjs, schemas/repository-adapter.schema.json, scaffold-repo.mjs |
| Depends on | none |
| Acceptance criteria | - As in F-09 |
| Verification | npm test |
| Security | Never auto-approve |
| Expected benefit | Shorter idle time |

### T-16 — Deterministic failure signatures and rule of two (P2, 2 points)

| Field | Detail |
| --- | --- |
| Findings | F-10 |
| Objective | Stop at the second identical failure |
| Current problem | Model-supplied signature; limit 3 |
| Proposed solution | Derive from registry; default 2 |
| Affected components | graph-state.mjs, lib/task-store.mjs |
| Depends on | none |
| Acceptance criteria | - As in F-10 |
| Verification | npm test |
| Security | None |
| Expected benefit | One fewer wasted cycle |

### T-21 — Adapter highRiskSymbols (P2, 2 points)

| Field | Detail |
| --- | --- |
| Findings | F-14 |
| Objective | Risk classing beyond the listed stacks |
| Current problem | Fixed symbol list |
| Proposed solution | Adapter field validated by schema and scaffold-repo |
| Affected components | task-contract.mjs, schemas/repository-adapter.schema.json, scaffold-repo.mjs |
| Depends on | none |
| Acceptance criteria | - As in F-14 |
| Verification | npm test |
| Security | Repository may raise risk, never lower it |
| Expected benefit | Framework neutrality |

## Phase E — Operational excellence

Usage data, upgrade hygiene, review yield

### T-17 — Record hook durations and skill and agent starts (P2, 3 points)

| Field | Detail |
| --- | --- |
| Findings | O3, F-17 |
| Objective | Usage and cost data |
| Current problem | Cannot rank components |
| Proposed solution | Append to the events ledger from hooks; metrics report aggregates |
| Affected components | hooks, delivery-events.mjs, delivery-metrics.mjs |
| Depends on | none |
| Acceptance criteria | - Report shows per-hook P50 and skill counts |
| Verification | npm test |
| Security | No arguments or paths in events |
| Expected benefit | Basis for pruning |

### T-18 — doctor: stale version paths and temp files (P2, 2 points)

| Field | Detail |
| --- | --- |
| Findings | F-11 |
| Objective | No old-version execution after upgrades |
| Current problem | Pinned cache paths |
| Proposed solution | Scan and report |
| Affected components | skills/doctor |
| Depends on | none |
| Acceptance criteria | - As in F-11 |
| Verification | Manual doctor run in a fixture |
| Security | Read-only |
| Expected benefit | Upgrade hygiene |

### T-23 — Per-review-pass cost and yield in metrics (P2, 2 points)

| Field | Detail |
| --- | --- |
| Findings | F-15 |
| Objective | Size reviews by evidence |
| Current problem | Yield unknown |
| Proposed solution | Record pass duration and blocking findings |
| Affected components | task-contract.mjs review, delivery-metrics.mjs |
| Depends on | T-17 |
| Acceptance criteria | - As in F-15 |
| Verification | npm test |
| Security | Keep the security pass |
| Expected benefit | Basis for merging passes |
