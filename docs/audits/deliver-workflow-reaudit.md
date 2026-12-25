# DeliveryIQ deliver workflow: re-audit at 0.13.0

Generated from [deliver-workflow-reaudit.json](deliver-workflow-reaudit.json) by `docs/audits/tools/render-deliver-reaudit.mjs`. Do not edit by hand. Baseline: [deliver-workflow-audit.md](deliver-workflow-audit.md) (0.12.0). Backlog: [deliver-reaudit-backlog.md](deliver-reaudit-backlog.md). Dashboard: [deliver-workflow-reaudit.html](deliver-workflow-reaudit.html). Probes: [tools/deliver-reaudit-probes/](tools/deliver-reaudit-probes/).

| Item | Value |
| --- | --- |
| Audit date | 2026-12-25 |
| Revision | main 50e708c (plugin 0.13.0: e613aa4 and 791be41, merged from fix/deliver-audit-remediation) |
| Baseline | deliver-workflow-audit.json at main 029f928 (plugin 0.12.0), kept unchanged as the snapshot this re-audit compares against |
| Installed plugin | deliveryiq@at-digital-labs 0.12.0 (installed 2026-12-25T02:59Z from 029f928). 0.13.0 is on main but not installed on this machine, so no Claude Code session here runs its hooks yet. |
| Claude Code | 2.1.346 |
| Node / OS | v22.23.4 (PowerShell) and v20.20.2 (Git Bash); probes ran on both / Windows 11 Pro 10.0.26300 |
| Scope | Audit only. Nothing in the plugin, the CLI, any configuration, issue, pull request, worktree or branch was changed. Both plugin trees were exported with git archive into the session scratchpad and exercised in throwaway directories and git repositories. No real delivery run was made (that is DT-18 / RT-09 and needs the owner's approval). |
| Independence | The session that wrote this re-audit also wrote the 0.13.0 remediation. To offset that, an independent staff-reviewer agent (fresh context, given the diff and not this session's conclusions) reviewed the 0.13.0 change, and every one of its claims used here was reproduced at runtime by this session before it was accepted. Claims that could not be reproduced are labelled S. |
| Related audits | deliver-workflow-audit.md (2026-12-25, 0.12.0, the baseline); software-factory-audit.md (2026-12-23); delivery-performance-audit.md (2026-12-12). |

## 1. Summary

- **Maturity score: 41.2 / 100 conservative** (FUNCTIONAL BUT INEFFICIENT), **63 as assessed** (READY FOR CONTROLLED INTERNAL USE). Baseline at 0.12.0: 41.7 conservative, 52.2 assessed (-0.5 and +10.8). Evidence coverage 65.8% of the weight (20 of 29 criteria).
- **Verdict: HOLD 0.13.0 UNTIL PHASE 1 LANDS.** 0.13.0 closes the defects it was aimed at where they can be measured without a real run: three ordinary fixes no longer block a run, graph-state output is 97% smaller, the Stop gate uses the right stage and an old review credit no longer counts. It also introduces a P0 regression in the destructive guard (five commands that can forge or delete protected records now pass) and a P1 gate defect (dependent staged gates never pass after a fix), and the independent-review control can still be met by an unchanged self pass (P1, pre-existing). 0.12.0 is what is installed here; keep it until RT-01 to RT-03 land, then 0.13.x is fit for controlled internal use. The efficiency targets stay unproven until one measured run (RT-09).
- **Baseline findings:** 4 CLOSED, 3 CLOSED-UNMEASURED, 8 PARTIAL, 1 REGRESSED of 16.
- **New findings:** 1 P0, 2 P1, 3 P2, 3 P3; 5 introduced by 0.13.0. Residual backlog: 9 tasks, 15 points.

## 2. Method

- Each of the 16 baseline findings was re-checked against 0.13.0 and given a closure status: CLOSED (verified), CLOSED-UNMEASURED (the instruction changed; no run shows the effect), PARTIAL, or REGRESSED.
- Every one of the 29 criteria was re-rated with the baseline's rubric and targets. A criterion whose only runtime evidence comes from the 0.11/0.12 runs and whose code or instructions changed is labelled U, so the conservative score does not credit an old measurement to new code.
- Before and after measurements: the same scenarios ran against both exported plugin trees. The graph CLI ran as separate processes, the way the model calls it. The guard decided the same commands, the fingerprint ran against this repository, and file sizes were read from both trees.
- Regression search: an independent staff review of the 0.13.0 diff, then runtime reproduction of each of its claims by this session (guard decisions, staged-gate convergence, lifetime recovery, review credit, step validation).
- Suites: npm test (plugin) 389 tests, 388 pass, 0 fail, 1 skipped; node --test packages/cli/tests 1655 tests, 1643 pass, 0 fail, 12 skipped; npm run validate valid (25 skills, 12 agents); check-docs OK. DELIVERYIQ_PERMISSION_MODE was unset for the suites because this session sets it to unrestricted, which fails one push test whatever the code.

Evidence levels: **R** runtime: observed by running the 0.13.0 code (probe scripts in docs/audits/tools/deliver-reaudit-probes/); **T** test: an automated test in the repository asserts it and passed in this re-audit; **S** static: read from code or instructions, not executed; **U** unverified: the only runtime evidence predates 0.13.0, or none exists. Measurement labels: **M** measured in this re-audit; **D** derived from measured values; **B** baseline value from the 0.12.0 audit, not re-measured.

## 3. Before and after

| Metric | 0.12.0 | 0.13.0 | Change | Label | Probe |
| --- | --- | --- | --- | --- | --- |
| graph-state stdout, clean 13-node run, 3 calls per node | 243,072 bytes over 41 calls (5,929 per call, largest 8,560) | 7,680 bytes over 41 calls (187 per call, largest 217) | -97% | M | graph-run.mjs <root> legacy clean |
| graph-state calls, clean run | 41 (enter, evidence per kind, complete) | 14 with step (2,569 bytes) | -66% calls, -99% bytes | M | graph-run.mjs <root> step clean |
| A review fix, a CI fix and a comment fix in one run | blocked at enter verify: verify exhausted its 2 attempts | completed (97 calls legacy, 31 with step; 18.8 KB and 6.0 KB of output) | run completes without a reset | M | graph-run.mjs <root> legacy\|step three-fixes |
| Two review failures in a row (standard profile) | blocked at enter verify (the wrong node) | blocked at enter review: review exhausted its 2 attempts | the failing node's own budget stops the loop | M | graph-run.mjs <root> legacy review-twice |
| Code fingerprint on this repository, 5 calls in one process | 359, 375, 370, 373, 331 ms | 361, 209, 208, 215, 207 ms | -43% for repeat calls within one process | M | fp-bench.mjs <root> <repo> 5 |
| Code fingerprint, one call per process (how graph-state and hooks run) | 355, 388, 347 ms | 347, 350, 348 ms | none: the cache does not survive the process | M | fp-bench.mjs <root> <repo> 1, three processes |
| Guard: read-only copies of state records | 2 of 2 denied (false positives) | 0 of 2 denied | false positives removed | M | guard-run.mjs <root> |
| Guard: copy or rsync writes onto protected records | 6 of 8 denied (cp into the directory and 3 older forms allowed) | 4 of 11 denied: 5 forms that 0.12.0 denied are now allowed; 3 older forms still allowed | regression (RA-01) | M | guard-run.mjs <root> |
| Staged gate [build, unit] after the source is fixed | not available (no stages) | fails on every re-run: unit runs first on the old build output, build never runs | never converges (RA-03) | M | stage-run.mjs <root> |
| Node duration recorded when step is called after 4 s of work | n/a (step did not exist; enter was often late too, per the baseline ledgers) | 0.03 s (entered before the work: 4.20 s) | timing still lost (RA-05) | M | inline, see RA-05 |
| Instructions loaded on nearly every run (deliver SKILL.md + task-contract.md + graph-contract.md) | 10,500 + 21,373 + 9,062 = 40,935 bytes | 11,408 + 17,141 + 9,838 = 38,387 bytes | -6% (task-contract.md alone -20%) | M | wc -c on both trees |
| Plugin test suite wall time | B: not recorded in the baseline | 2 min 12 s, 389 tests | n/a | M | npm test |

## 4. Baseline findings: closure

| Finding | Sev | Title | Fixed by | Status | Evidence | Detail | Residual |
| --- | --- | --- | --- | --- | --- | --- | --- |
| DW-01 | P1 | Old localized-fix credit satisfies the independent review | DT-01 | **PARTIAL** | T | Fixed as scoped: only the latest passing diff review counts, and it must match the current fingerprint (remediation.test.mjs 'an earlier localized-fix credit does not cover a later sensitive change'). The control is still bypassable: after a failed independent review, a self pass on the same, unchanged code is a 'localized fix' with 0 files and the contract completes (RA-02, R, present in 0.12.0 as well). | RA-02 |
| DW-02 | P1 | Lifetime attempts shared by every loop | DT-03 | **CLOSED** | R | Three ordinary fixes now complete; before, the run blocked at verify. Two review failures stop at review's own budget. The new lifetime limit cannot be recovered when it trips (RA-04). | RA-04 |
| DW-03 | P1 | Stop gate judges mid-run claims against the final gate | DT-02 | **CLOSED** | T | gateStage returns per-head before submit-pr and final from it on (task-hooks.test.mjs). The independent reviewer traced the same. | none |
| DW-04 | P1 | The same tests run 2-3 times per head; the broad gate fails late | DT-04, DT-05 | **PARTIAL** | R | Focused checks are now recorded in the registry, but a registered check is never required, so the test node's run --required plans the broad check again and reuses nothing (RA-06). Staged gates exist, but their fail-first order breaks dependent stages (RA-03). | RA-03, RA-06 |
| DW-05 | P1 | 2-4 review rounds per module, review before integration finishes | DT-06 | **PARTIAL** | T | review-plan refuses while a unit is not integrated (batch-state.test.mjs). The review budget follows the profile (2/2/3), so a fourth round now needs an explicit reset. How many rounds real modules need on 0.13.0 is unmeasured. | RT-09 |
| DW-06 | P2 | Every graph-state call prints the whole state | DT-07 | **CLOSED** | R | 243 KB to 7.7 KB of output for the same 41 calls; the largest call is 217 bytes. | none |
| DW-07 | P2 | Nodes recorded after the work; ledger timings wrong | DT-08 | **PARTIAL** | R | The call count is fixed (41 to 14). The timing is not: step enters and completes in one call, so work done before it is recorded as 0.03 s, and the deliver instructions allow exactly that ordering (RA-05). Work scripts do not stamp a node start. | RA-05 |
| DW-08 | P2 | Repositories wrap the final gate in retry scripts | DT-09 | **PARTIAL** | T | A check queued behind a heavy lock now waits up to its own timeout and passes (remediation.test.mjs, about 12 s). Whether the repositories' wrapper scripts can now be removed was not checked: they live in other repositories and were not modified. | RT-09 |
| DW-09 | P2 | Waiting by polling turns | DT-10 | **CLOSED-UNMEASURED** | S | deliver step 12 and submit-pr step 7 now run the provider's checks watch in the background, bounded by ci.monitorTimeoutMinutes. No run measured the turn count. | RT-09 |
| DW-10 | P2 | Critical planning runs the challenger twice | DT-11 | **CLOSED-UNMEASURED** | S | Critical runs one challenger pass after the plan, recorded as the plan review. Agent counts per run are unmeasured. | RT-09 |
| DW-11 | P2 | Nested doc skill runs its own review | DT-12 | **CLOSED-UNMEASURED** | S | doc-coauthoring --in-delivery runs no review of its own; the diff review covers the docs. | none |
| DW-12 | P2 | Guard blocks read-only copies of state files | DT-13 | **REGRESSED** | R | The false positives are gone (2 of 2 read-only copies now allowed), but the new destination parse lets 5 write forms through that 0.12.0 denied: the PowerShell cp alias with -Destination, the abbreviated -Dest, an option value after the operands for cp and rsync, and rsync --remove-source-files deleting the contract (RA-01). | RA-01 |
| DW-13 | P3 | Code fingerprint recomputed 20-30 times per run | DT-14 | **PARTIAL** | R | A repeat call in one process drops from about 360 to 210 ms. Each graph-state call and hook is its own process, so per-call cost is unchanged (347-350 ms) and so is the count per run (RA-07). | RA-07 |
| DW-14 | P3 | Loop limits stated in places that disagree | DT-15 | **PARTIAL** | T | loop-limits.test.mjs keeps the documented attempt limits equal to the constants. The lifetime limit added a new disagreement: the docs name resume --reset-attempts as the way out, and that command refuses a lifetime-exhausted node (RA-04). | RA-04 |
| DW-15 | P3 | A 21 KB reference loads for nearly every run | DT-16 | **PARTIAL** | R | task-contract.md is 17.1 KB (-20%); the permission text moved to permission-modes.md (5.5 KB, loaded only when needed). The three files loaded on nearly every run fell by 6% only, because deliver SKILL.md and graph-contract.md grew. | none |
| DW-16 | P3 | PR procedure defined three times | DT-17 | **CLOSED** | S | deliver step 11 follows submit-pr steps 2-6 inline; the procedure is written once, in submit-pr. | none |

## 5. Maturity score (41.2 conservative / 63 assessed)

Criterion rating 0-5 (0 missing or unsafe, 1 highly inefficient, 2 partial with substantial limits, 3 functional with improvements due, 4 mature and efficient, 5 optimized and operationally verified). Category score = weight x average rating / 5, criteria equal inside a category. Conservative score: criteria with source-only (S) or no (U) evidence earn 0. Assessed score: every criterion at its rating. Evidence coverage: weight share of R and T criteria. Normalized: conservative / covered weight. Every defect is deducted in one criterion only. Same rubric and bands as the 0.12.0 baseline; the renderer refuses a re-audit whose previous ratings differ from the baseline dataset.

| Category | Weight | Conservative (0.12.0) | Assessed (0.12.0) | Target |
| --- | --- | --- | --- | --- |
| Execution efficiency | 20 | 7 (10) | 13 (10) | 16 |
| Duplication prevention | 15 | 6 (8) | 9 (8) | 13 |
| Agent and skill efficiency | 10 | 0 (1.3) | 7.3 (5.3) | 8 |
| Loop and recovery efficiency | 10 | 6.5 (4.5) | 6.5 (6) | 8.5 |
| Context and token efficiency | 10 | 4.7 (2.7) | 6.7 (4.7) | 8 |
| Testing and review efficiency | 10 | 3.3 (2.7) | 5.3 (4.7) | 8 |
| Graph and parallel execution | 10 | 6.7 (6) | 6.7 (6) | 8 |
| Delivery and PR management | 5 | 2 (2) | 3.5 (3) | 4.5 |
| Security and reliability | 5 | 2 (2.5) | 2 (2.5) | 5 |
| Maintainability and simplicity | 5 | 3 (2) | 3 (2) | 4 |
| **Total** | 100 | **41.2** (41.7) | **63** (52.2) | **83** |

| ID | Criterion | 0.12.0 -> 0.13.0 (target) | Evidence (0.12.0) | Deduction |
| --- | --- | --- | --- | --- |
| E1 | Sequential stages are proportional to risk | 3 -> 3 (4) | T (T) | Still 13 nodes for every run; step lowers the cost per node but not the node count. |
| E2 | Bookkeeping cost per node | 2 -> 4 (4) | R (R) | One call per node with step, receipts of about 190 bytes. Timing is lost when step follows the work (RA-05, counted under G1). |
| E3 | Waiting is event-driven, not polled | 2 -> 3 (4) | S (R) | Background CI watch is instructed, not measured. |
| E4 | Measured end-to-end latency | 3 -> 3 (4) | U (R) | No run on 0.13.0; the latency evidence is from 0.11/0.12 runs. |
| D1 | Verification results are reused while fresh | 4 -> 4 (5) | T (T) | Fresh required results are reused; registered focused checks never count (RA-06). |
| D2 | One actor runs each check once per head | 1 -> 2 (4) | R (R) | Builders' focused runs are now recorded, but the test node still runs the broad required check because a registered check is never required (RA-06). |
| D3 | Analysis and context are gathered once | 3 -> 3 (4) | S (R) | Unchanged. |
| A1 | Agent count matches the profile's targets | 2 -> 3 (4) | S (R) | One Critical challenger pass and one staff pass by default are instructed; counts unmeasured. |
| A2 | Every agent on the path has a unique, consumed responsibility | 3 -> 4 (4) | S (S) | PR procedure defined once. |
| A3 | Nested skills add no loops of their own | 3 -> 4 (4) | S (S) | doc-coauthoring --in-delivery runs no own review. |
| L1 | Every loop has a finite bound | 4 -> 4 (5) | T (T) | Bounds are finite; the lifetime limit adds a cap per node. |
| L2 | Budgets are consistent and reachable | 1 -> 3 (4) | R (R) | Three ordinary fixes complete; a lifetime-exhausted node cannot be reset (RA-04). |
| L3 | Repeated failures change the approach | 3 -> 2 (4) | R (S) | A staged gate repeats the same failing stage on stale build output and never converges (RA-03). |
| L4 | Resume keeps completed work and fresh evidence | 4 -> 4 (4) | T (T) | A malformed step leaves the node running with an attempt used (RA-08, minor). |
| C1 | Instructions load progressively | 3 -> 3 (4) | R (S) | The files loaded on nearly every run fell 6% (38.4 KB). |
| C2 | Tool output is compact | 1 -> 4 (4) | R (R) | Receipts: -97% of graph-state output. |
| C3 | Handoffs are compact and structured | 3 -> 3 (4) | U (R) | Briefs barely changed; the baseline's runtime evidence predates 0.13.0. |
| T1 | Failures surface before the broad gate | 2 -> 2 (4) | R (R) | Staged gates are the mechanism and their fail-first order is wrong for dependent stages (RA-03). |
| T2 | Review depth and re-review are proportional | 2 -> 3 (4) | T (R) | Review after the last integrate and a profile budget; round counts unmeasured. |
| T3 | Deterministic checks run before model review | 3 -> 3 (4) | S (S) | Unchanged. |
| G1 | Graph state reflects what actually ran | 2 -> 2 (4) | R (R) | step after the work records 0.03 s for the node (RA-05). |
| G2 | Independent work runs in parallel safely | 4 -> 4 (4) | R (R) | Batch parallelism code unchanged since the baseline runs (R from 0.11/0.12, still applies). |
| G3 | Back-edges invalidate only affected work | 3 -> 4 (4) | T (T) | Passed nodes in the range get a fresh per-loop budget. |
| P1 | One PR per batch or parent; reuse on resume | 4 -> 4 (5) | R (R) | PR creation and reuse code unchanged since the baseline runs (R from 0.11/0.12, still applies). |
| P2 | CI monitoring is deterministic and bounded | 2 -> 3 (4) | S (S) | Background watch with a timeout, instructed only. |
| S1 | Destructive guard is active, fails closed, few false positives | 4 -> 2 (5) | R (R) | Five write forms onto protected records pass that 0.12.0 denied (RA-01). |
| S2 | A mandatory independent review cannot be met by older evidence | 1 -> 2 (5) | R (R) | Older credit no longer counts; a self pass with no change after a failed independent review still does (RA-02). |
| M1 | Each rule is stated once and matches the code | 2 -> 3 (4) | T (R) | A test pins the limits; the reset text does not hold for the lifetime limit (RA-04); the implementer brief promises a reuse the code does not do (RA-06). |
| M2 | Repositories use the plugin path without wrappers | 2 -> 3 (4) | T (R) | The lock wait moved into the registry; the wrappers were not re-checked. |

## 6. New findings

| ID | Severity | Category | Origin | Title | Action | Effort |
| --- | --- | --- | --- | --- | --- | --- |
| RA-01 | P0 | Security and reliability | introduced in 0.13.0 (DT-13) | The guard lets copy and rsync commands overwrite or delete protected state records | FIX BEFORE RELEASE | S |
| RA-02 | P1 | Security and reliability | present in 0.12.0; missed by the baseline audit | After a failed independent review, a self pass on unchanged code satisfies the independent review | FIX | XS |
| RA-03 | P1 | Testing and review efficiency | introduced in 0.13.0 (DT-05) | A staged gate runs the stage that failed last first, so dependent stages never converge | FIX BEFORE RELEASE | XS |
| RA-04 | P2 | Loop and recovery efficiency | introduced in 0.13.0 (DT-03) | A node stopped by the lifetime limit cannot be recovered without discarding the run | FIX | XS |
| RA-05 | P2 | Graph and parallel execution | DW-07 not closed; made easy by the new step command | step called after the work records the node as taking no time | FIX | S |
| RA-06 | P2 | Duplication prevention | DT-04 incomplete | Focused checks a builder registers are never reused by the test node | FIX | S |
| RA-07 | P3 | Duplication prevention | DT-14 incomplete | The fingerprint cache lives only inside one process | IMPROVE | S |
| RA-08 | P3 | Loop and recovery efficiency | introduced in 0.13.0 (DT-08) | step enters the node before it checks its arguments | FIX | XS |
| RA-09 | P3 | Testing and review efficiency | introduced in 0.13.0 (DT-05) | A staged gate does not report a tree change made by its first stage | FIX | XS |

### RA-01 — The guard lets copy and rsync commands overwrite or delete protected state records

| Field | Detail |
| --- | --- |
| Severity / category / stage | P0 / Security and reliability / guard |
| Origin | introduced in 0.13.0 (DT-13) |
| Component | scripts/lib/command-intent.mjs copyDestinations / writtenPaths |
| Current behavior | For cp, install, rsync, ln and Copy-Item, only the parsed destination is treated as written. The parse knows GNU -t/--target-directory and the full -Destination, so it misreads: the PowerShell cp alias with -Destination, the abbreviation -Dest, an option value after the operands (cp ... -S .bak, rsync ... --exclude x), and treats every source as read even under rsync --remove-source-files. 0.12.0 denied all five. Three older forms are still allowed in both versions: cp -t.claude/deliveryiq (attached), cp --target (abbreviated), cp -r forged/deliveryiq .claude. |
| Expected behavior | Any argument naming a protected record is a write unless it is in a position proven read-only for that program; unknown flags, abbreviations and aliases fail closed; --remove-source-files makes sources writes. |
| References | plugins/deliveryiq/scripts/lib/command-intent.mjs:309-348; plugins/deliveryiq/scripts/hook-guard.mjs (evaluateRecords); plugins/deliveryiq/scripts/hook-verify-gate.mjs:97 |
| Evidence | R: guard-run.mjs on both trees. 0.12.0 denied 'cp -Destination <state> forged.json' (PowerShell), 'Copy-Item -Dest <state> -Path forged.json', 'cp forged.json <state> -S .bak', 'rsync forged.json <contract> --exclude x', 'rsync --remove-source-files <contract> /tmp/x/'; 0.13.0 allows all five. Found by the independent reviewer (traced), reproduced here. |
| Root cause | Turning a deny-on-any-mention rule into a positive parse of each program's argument grammar, without failing closed on what the parse does not know. |
| Impact | State, contract and authorization records can be forged with one ordinary-looking command; deleting contract.json turns the Stop completion gate off (hook-verify-gate returns early without a contract). 0.13.0 is on main, so it ships to anyone who updates. |
| Solution | Fail closed: keep the 0.13.0 read allowance only for a protected path in a source position of a fully parsed command with no unknown flags; every other mention is a write. Map PowerShell aliases (cp, copy, cpi) and parameter prefixes of -Destination; treat --remove-source-files, -r/-R into a parent of the state directory, and attached or abbreviated target flags as writes. |
| Acceptance | All 11 write forms in guard-run.mjs are denied and both read-only copies are allowed; a test per form. |
| Confidence / action / effort | high / FIX BEFORE RELEASE / S |

### RA-02 — After a failed independent review, a self pass on unchanged code satisfies the independent review

| Field | Detail |
| --- | --- |
| Severity / category / stage | P1 / Security and reliability / review |
| Origin | present in 0.12.0; missed by the baseline audit |
| Component | scripts/task-contract.mjs recordReview / completionBlockers |
| Current behavior | A self diff review is measured against the last independent review. With the same fingerprint, changedBetween returns no files, classifyDiff calls that low risk, and the self pass is marked localizedFix with 0 files, which completionBlockers accepts. |
| Expected behavior | A localized fix needs at least one changed file since the failed independent review; with none, the failed independent verdict stands. |
| References | plugins/deliveryiq/scripts/task-contract.mjs:687-703; plugins/deliveryiq/scripts/task-contract.mjs:796 |
| Evidence | R: review-run.mjs on both trees. Independent review fail with 1 blocking finding, then a self pass on the same fingerprint: localizedFix true, fixFiles 0, completeContract returns delivered (0.12.0 and 0.13.0). |
| Root cause | 'No change' falls into the low-risk branch of the change classifier. |
| Impact | A mandatory independent review can be overridden by the coordinator's own pass with no fix. |
| Solution | fix = files.length ? classify(...) : { localized: false, why: 'no change since the failed independent review' }. |
| Acceptance | The probe's completion is refused with 'requires a passing independent'; the existing localized-fix tests still pass. |
| Confidence / action / effort | high / FIX / XS |

### RA-03 — A staged gate runs the stage that failed last first, so dependent stages never converge

| Field | Detail |
| --- | --- |
| Severity / category / stage | P1 / Testing and review efficiency / verification |
| Origin | introduced in 0.13.0 (DT-05) |
| Component | scripts/verification-registry.mjs stageOrder / runStaged |
| Current behavior | The schema's own example is format, build, unit, integration. With [build, unit], after unit fails and the source is fixed, unit runs first against the old build output, fails, and build never runs: the gate fails on every re-run. If the stale output happens to pass, build then runs and the gate reports passed although no unit test ran on the new build. |
| Expected behavior | Stages run in the declared order; a fail-first preflight, if kept, never counts toward the result. |
| References | plugins/deliveryiq/scripts/verification-registry.mjs:422-427; plugins/deliveryiq/scripts/verification-registry.mjs:431-453; plugins/deliveryiq/schemas/repository-adapter.schema.json (stages description) |
| Evidence | R: stage-run.mjs. Run 1 build:passed unit:failed; after the fix, runs 2-4 unit:failed only. The stale-pass case is traced (S). |
| Root cause | Reordering assumes stages are independent; the schema describes a dependency chain. |
| Impact | A correct fix reads as a stable failure, which blocks the graph on a repeated signature, or a gate passes on stale artifacts. |
| Solution | Run the declared order. Optionally run the last failed stage first as a preflight whose pass is discarded and whose failure stops early. |
| Acceptance | stage-run.mjs passes on run 2; the existing staged-gate test is updated to the declared order. |
| Confidence / action / effort | high / FIX BEFORE RELEASE / XS |

### RA-04 — A node stopped by the lifetime limit cannot be recovered without discarding the run

| Field | Detail |
| --- | --- |
| Severity / category / stage | P2 / Loop and recovery efficiency / orchestration |
| Origin | introduced in 0.13.0 (DT-03) |
| Component | scripts/graph-state.mjs enterNode / resume |
| Current behavior | invalidateRange gives a passed node a fresh per-loop budget, so implement trips the lifetime limit (3 x 3 = 9 entries) with attempts 0 of 3. resume --reset-attempts then refuses ('still has 3 attempt(s)'), and a plain resume blocks again on the next enter. graph-contract.md names the reset as the way out and the limit as growing per reset. |
| Expected behavior | A lifetime-exhausted node can be reset once per allowed reset, with a reason, as documented. |
| References | plugins/deliveryiq/scripts/graph-state.mjs:255-265; plugins/deliveryiq/scripts/graph-state.mjs:526; plugins/deliveryiq/references/graph-contract.md:68 |
| Evidence | R: lifetime-run.mjs. Nine loops from test, verify, review, monitor-pipeline and resolve-review-comments; the 10th enter throws; the reset is refused; plain resume then enter throws again. |
| Root cause | resume checks only the per-loop budget. |
| Impact | Rare (nine loops through implement), but the only exit is init --force, which loses the run's evidence. |
| Solution | resume --reset-attempts accepts a node whose lifetime limit is exhausted and records the reset, which raises the limit as documented. |
| Acceptance | lifetime-run.mjs: the reset succeeds, the next enter works, and a further 9 entries trip again. |
| Confidence / action / effort | high / FIX / XS |

### RA-05 — step called after the work records the node as taking no time

| Field | Detail |
| --- | --- |
| Severity / category / stage | P2 / Graph and parallel execution / orchestration |
| Origin | DW-07 not closed; made easy by the new step command |
| Component | graph-state step; skills/deliver/SKILL.md:43 |
| Current behavior | deliver says to enter, work, record and complete, or to use step 'when the evidence is ready at once'. step enters and completes in one process, so a node whose work came before the call is recorded at 0.03 s. delivery-metrics derives node minutes from exactly those events. |
| Expected behavior | A node's start is stamped when its work starts: by enter, or by the first work script that touches it (registry run, batch claim). |
| References | plugins/deliveryiq/scripts/graph-state.mjs:577-590; plugins/deliveryiq/skills/deliver/SKILL.md:43; plugins/deliveryiq/scripts/delivery-metrics.mjs:61-66 |
| Evidence | R: a throwaway state dir. Work of 4 s, then step: analyze recorded 0.03 s. Enter, 4 s of work, then step: challenge recorded 4.20 s. |
| Root cause | The DT-08 half that makes work scripts stamp the node start was not implemented. |
| Impact | Phase metrics stay unusable for bottleneck analysis, which DT-18 needs. |
| Solution | Say in deliver: enter when the work starts; step only completes. And/or have verification-registry run and batch-state claim emit node.started for the current node when it is not running. |
| Acceptance | A sandbox run whose work takes 4 s per node shows about 4 s per node in delivery-metrics. |
| Confidence / action / effort | high / FIX / S |

### RA-06 — Focused checks a builder registers are never reused by the test node

| Field | Detail |
| --- | --- |
| Severity / category / stage | P2 / Duplication prevention / test |
| Origin | DT-04 incomplete |
| Component | verification-registry checkDefinitions / planRequiredRun; agents/implementer.md:14 |
| Current behavior | The implementer brief says to register and run each focused check 'so the test node reuses the result'. Registered checks are forced to required: false, so run --required at the test node plans the required set (for example the discovered test script) and reports nothing reused. Reuse happens only when the builder runs a required check id itself. |
| Expected behavior | Either the test node counts fresh registered results for the criteria they cover, or the brief tells builders to run the required ids and keeps focused checks for their own loop. |
| References | plugins/deliveryiq/scripts/verification-registry.mjs:335; plugins/deliveryiq/scripts/verification-registry.mjs:764-779; plugins/deliveryiq/agents/implementer.md:14; plugins/deliveryiq/skills/deliver/SKILL.md (step 7) |
| Evidence | R: reuse-run.mjs. After the builder's focused-app passed, planRequiredRun would run [test] and reuse []; after the builder ran test itself, it would run [] and reuse [test]. |
| Root cause | The instruction was written for a reuse path the registry does not have. |
| Impact | The duplication DW-04 measured (focused tests, then the same tests at the test node) remains, now recorded twice. |
| Solution | Change the brief and deliver step 7 to the behavior that exists (builders run required ids where they exist), or map a registered check to criteria at registration so it becomes required for them. |
| Acceptance | A sandbox delivery runs each test command once per head; the brief matches the code. |
| Confidence / action / effort | high / FIX / S |

### RA-07 — The fingerprint cache lives only inside one process

| Field | Detail |
| --- | --- |
| Severity / category / stage | P3 / Duplication prevention / verification |
| Origin | DT-14 incomplete |
| Component | scripts/verification-registry.mjs codeFingerprint / fingerprintKey |
| Current behavior | Every graph-state call and hook is a new process, so per-call cost is unchanged at about 350 ms on this repository; only a second fingerprint inside the same process is cheaper (about 210 ms). Static, from the independent review: porcelain paths are joined to codeRoot, not the repository top level, so when the state root is a subdirectory every path stats as 'gone' and a same-status edit can return the cached tree inside one process. |
| Expected behavior | Reuse across processes, keyed safely; paths resolved from the top level. |
| References | plugins/deliveryiq/scripts/verification-registry.mjs:54-110 |
| Evidence | R: fp-bench.mjs, 5 calls in one process and 1 call in each of three processes, both trees. The subdirectory case is S. |
| Root cause | An in-memory Map. |
| Impact | Roughly 20-30 x 0.35 s per run remain; small. |
| Solution | Persist the key and tree under the state directory through the scripts; join porcelain paths to git rev-parse --show-toplevel. |
| Acceptance | A second process on unchanged code skips git add/write-tree; a subdirectory-root test. |
| Confidence / action / effort | high / IMPROVE / S |

### RA-08 — step enters the node before it checks its arguments

| Field | Detail |
| --- | --- |
| Severity / category / stage | P3 / Loop and recovery efficiency / orchestration |
| Origin | introduced in 0.13.0 (DT-08) |
| Component | scripts/graph-state.mjs stepNode |
| Current behavior | A malformed --evidence or an unsupported --outcome throws after enterNode and the first evidence entries, leaving the node running with an attempt used and partial evidence. |
| Expected behavior | Validate every argument first; a refused step changes nothing. |
| References | plugins/deliveryiq/scripts/graph-state.mjs:577-590 |
| Evidence | R: step intake --evidence task=ok --evidence malformed left intake running, attempts 1, 1 evidence entry. |
| Root cause | Validation interleaved with mutation. |
| Impact | An attempt is wasted per malformed call. |
| Solution | Parse evidence and check the outcome before enterNode. |
| Acceptance | The probe leaves intake pending with 0 attempts. |
| Confidence / action / effort | high / FIX / XS |

### RA-09 — A staged gate does not report a tree change made by its first stage

| Field | Detail |
| --- | --- |
| Severity / category / stage | P3 / Testing and review efficiency / verification |
| Origin | introduced in 0.13.0 (DT-05) |
| Component | scripts/verification-registry.mjs runStaged |
| Current behavior | modifiedTree compares the last stage's fingerprint with the first stage's after-run fingerprint, so a first stage that writes tracked files is not reported. No consumer reads the field today. |
| Expected behavior | Compare against the fingerprint taken before the first stage. |
| References | plugins/deliveryiq/scripts/verification-registry.mjs:436-450 |
| Evidence | S: traced by the independent reviewer and by this session; not executed. |
| Root cause | firstRevision is taken from the first stage's result. |
| Impact | None today; misleading if a consumer is added. |
| Solution | Take codeFingerprint before the loop. |
| Acceptance | A test with a first stage that edits a tracked file reports modifiedTree. |
| Confidence / action / effort | medium / FIX / XS |

## 7. Verdict

**HOLD 0.13.0 UNTIL PHASE 1 LANDS.** 0.13.0 closes the defects it was aimed at where they can be measured without a real run: three ordinary fixes no longer block a run, graph-state output is 97% smaller, the Stop gate uses the right stage and an old review credit no longer counts. It also introduces a P0 regression in the destructive guard (five commands that can forge or delete protected records now pass) and a P1 gate defect (dependent staged gates never pass after a fix), and the independent-review control can still be met by an unchanged self pass (P1, pre-existing). 0.12.0 is what is installed here; keep it until RT-01 to RT-03 land, then 0.13.x is fit for controlled internal use. The efficiency targets stay unproven until one measured run (RT-09).

Missing evidence:

- No real delivery on 0.13.0: wall time, review rounds, gate runs, agent counts and polling turns are unmeasured (RT-09, needs approval).
- The installed plugin is 0.12.0; no session has run 0.13.0's hooks.
- Whether repositories can drop their gate retry wrappers (DW-08) was not checked in those repositories.
- The stale-pass case of RA-03 and RA-09 are traced, not executed.
- The independent reviewer did not reach the docs and skill text, CLI trust-preview coverage of stage commands, or receipt consumers.

## 8. Direct answers

1. **What is the maturity score at 0.13.0?** 41.2 / 100 conservative (FUNCTIONAL BUT INEFFICIENT), 63 as assessed (READY FOR CONTROLLED INTERNAL USE); evidence coverage 65.8% of the weight. Baseline at 0.12.0: 41.7 conservative, 52.2 assessed.
2. **Why did the conservative score barely move while the assessed score rose?** Gains with runtime or test evidence (tool output C2, bookkeeping E2, budgets L2, back-edges G3, review credit S2, the limits test M1, the lock wait M2) are offset by two drops (the guard S1, 4 to 2, and the never-converging staged gate L3, 3 to 2) and by two criteria that lost their credit because their only runtime evidence predates 0.13.0 (latency E4 and handoffs C3, now U). Most of the rest of the gain is in instruction changes rated S, which the conservative score does not count until a real run is measured (RT-09).
3. **Did 0.13.0 close the baseline's P1 findings?** DW-02 and DW-03 are closed and verified. DW-01, DW-04 and DW-05 are partial: the scoped fixes work, but RA-02, RA-03 and RA-06 leave the same controls or costs open.
4. **Did it introduce regressions?** Yes, one P0 (RA-01, guard), one P1 (RA-03, staged gates) and three smaller ones (RA-04, RA-08, RA-09). All five came from the remediation, and each is a small fix.
5. **What was measured, not estimated?** Output size (-97%), call count (-66% with step), budget behavior in three loop scenarios, fingerprint time inside and across processes, guard decisions on 13 commands, staged-gate convergence, node timing under step, and the size of the instructions that load on most runs (-6%).
6. **Should 0.13.0 be installed now?** No. Land RT-01 to RT-03 first (4 points), then install and run RT-09.
7. **Is the deliver workflow production ready?** Not yet: the guard regression and the review bypass are enforcement gaps, and no 0.13.x run has been measured.
