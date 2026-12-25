# DeliveryIQ deliver workflow: execution-level audit

Generated from [deliver-workflow-audit.json](deliver-workflow-audit.json) by `docs/audits/tools/render-deliver-audit.mjs`. Do not edit by hand. Backlog: [deliver-improvement-backlog.md](deliver-improvement-backlog.md). Dashboard: [deliver-workflow-audit.html](deliver-workflow-audit.html).

| Item | Value |
| --- | --- |
| Audit date | 2026-12-25 |
| Revision | main 029f928 (plugin 0.12.0, merge of PR #27); the plugin tree is unchanged at 062b00a, which only added the software factory audit docs |
| Installed plugin | deliveryiq@at-digital-labs 0.12.0 (0.10.0 and 0.11.0 caches still on disk) |
| Claude Code | 2.1.346 |
| Node / OS | v22.23.4 / Windows 11 Pro 10.0.26300 |
| Entry point | plugins/deliveryiq/skills/deliver/SKILL.md (disable-model-invocation: true, model opus, effort high) |
| Scope | Audit only. No implementation, configuration, issue, pull request, worktree or branch was changed. Validation ran in throwaway git repositories under the session scratchpad. GitHub was read only (issue #257 hierarchy, one GraphQL query). Historical evidence was read from ledgers and transcripts on this machine. |
| Reference book | Advanced Claude Code - Professional Edition (Javier Rayon) is used for the principles named in the brief: the rule of two corrections, the handful rule, proportional graphs and diagnosing by layer (harness, loop, spec, graph). The book was not re-read for this audit; the sections were taken as cited in the 2026-12-23 software factory audit. |
| Independence | This Claude session did not write PR #27. The 2026-12-23 software factory audit was written by a session that also wrote PR #26 (parent mode). This audit re-verifies every claim it reuses and does not inherit that audit's scores. |
| Related audits | docs/audits/delivery-performance-audit.md (2026-12-12, before remediation); docs/audits/software-factory-audit.md (2026-12-23, whole factory). This audit covers only the deliver execution chain at 0.12.0. |

## 1. Executive summary

- **Maturity score: 41.7 / 100 conservative** (FUNCTIONAL BUT INEFFICIENT); **52.2 as assessed** (FUNCTIONAL BUT INEFFICIENT). Evidence coverage 81.7% of the weight (23 of 29 criteria); normalized over covered criteria 51.
- **Verdict: READY FOR CONTROLLED INTERNAL USE.** The score sits in the FUNCTIONAL BUT INEFFICIENT band because this framework weighs efficiency heavily. Readiness is judged separately. Real module deliveries finish unattended with one PR each and no human wait, and the guard and gates work. It is not production ready while a mandatory independent review can be satisfied by an older localized-fix credit (DW-01, a security-control gap), two routine fixes block an unattended run (DW-02), and about a quarter of elapsed time goes to repeated tests, late-failing gates and extra review rounds.
- **Measured:** plan start to merge, per module median 391 min (368, 399, 577, 391, 383); ledger elapsed agrees (371.7, 580.2, 386.4, 393.8); busy time (union of main session and subagents) median 339 min; plan and plan review median 25 min; build (l0 lane alone 58-91 min, then 5-7 lanes in parallel) median 189 min; review and fix rounds median 147 min; final gate to merge median 73 min (range 38-180, driven by gate failures).
- **Findings:** 0 P0, 5 P1, 7 P2, 4 P3. Backlog: 18 tasks, 37 points, none above 3.
- **Target:** 83 if every target rating is reached and verified (PRODUCTION READY).

Strengths:

- Human waiting is gone: 0 min in every post-remediation run, against 340 min in the December baseline.
- Registry evidence reuse, scoped inputs and the final-stage split work as designed where checks are registered.
- Parent delivery runs one plan, one contract, one review, one gate and one PR; completed children are skipped; a second PR is refused.
- Every loop is finitely bounded and recoverable with a recorded reason.
- Hooks are cheap (about 0.5 s per turn for the Stop hooks; per-call hooks prefiltered) and the guard blocks real destructive commands in practice.
- Builder lanes run 5-7 wide with enforced disjoint ownership; builders carry about 85% of tokens, which is productive work.

## 2. Method and evidence

- Traced deliver/SKILL.md step by step into every script, reference, agent, nested skill and hook it names, and read the scripts' code rather than their documentation (graph-state, task-contract, verification-registry, hook-verify-gate, hook-stop-gate, hook-task-state, lib/task-hook, hook-guard, batch-state, review, doc-coauthoring).
- Reproduced suspected defects in throwaway repositories in the scratchpad by driving the real scripts: an attempt-budget cascade, the Stop gate's stage, graph-state output growth, a stale localized-fix credit, a guard false positive, and code-fingerprint cost.
- Measured six post-remediation ERP module deliveries (plugin 0.10.0 and 0.11.0, 2026-12-21 to 2026-12-25) from transcripts, ledgers and registries: wall, active and busy time, phases, agents, gate runs, review rounds, tokens.
- Read the parent issue kairos-erp#257 hierarchy live and normalized it with batch-state.mjs tree.
- Checked native capabilities against the installed claude 2.1.346 help and this session's tool list.

Evidence levels: **R** Runtime: observed in this audit's sandbox, measured from ledgers and transcripts of real deliveries on this machine, or read live from GitHub; **T** Deterministic tests: the plugin's node --test suites cover the behaviour (proves script behaviour, not model behaviour); **S** Source inspection only: no points in the conservative score; **U** No evidence. Measurement labels: **M** measured (ledger, transcript, registry or sandbox timing); **D** derived by arithmetic from measured values; **E** estimate, method stated; **S** static count from source (what the code and instructions make happen).

### Measured runs

| Session | Module | Date | Version | Outcome | Wall / active / busy min | Agents (builders / staff / security / plan-side) | Gate runs | Gate check-min | Review rounds | Output tok (M) | Cache-read tok (M) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| b8e2d985 | M30 | 2026-12-21 | 0.10.0 | merged PR #351 | 403 / 148 / 368 | 11 builders, 2 staff, 1 security, 4 plan-side (+architect) | 1 | 38 | n/a | 2.27 | 534 |
| 63e4163a | M24 | 2026-12-23 | 0.11.0 | merged PR #355 | 712 / 177 / 339 | 10 / 3 / 1 / 4 | 1 | 37.1 | 4 | 1.82 | 496 |
| 3ace7745 | M31 | 2026-12-23 | 0.11.0 | merged PR #353 | 583 / 190 / 403 | 12 / 3 (+1) / 1 / 4 | 4 | 130.3 | 4 | 2.61 | 569 |
| f7d15cc5 | M33 | 2026-12-24 | 0.11.0 | merged PR #356 | 397 / 139 / 313 | 9 / 4 / 1 / 3 | 2 | 61.2 | 3 | 1.53 | 387 |
| 516a76c3 | M32 | 2026-12-24 | 0.11.0 | merged PR #357 | 692 / 191 / 323 | 10 / 3 / 1 / 3 (+migration-safety) | 3 | 67.6 | 2 | 2.08 | 474 |
| 3f24cdc4 | M34 | 2026-12-24/25 | 0.11.0 | in progress (gate failed on 1 of 5,537 API tests; re-run running) | 637 / 174 / 340 | 10 / 3 / 1 / 3 (+2 general-purpose) | 2 | n/a | n/a | 2.07 | 474 |

| Aggregate | Value | Label | n |
| --- | --- | --- | --- |
| Plan start to merge, per module | median 391 min (368, 399, 577, 391, 383); ledger elapsed agrees (371.7, 580.2, 386.4, 393.8) | D | 5 |
| Busy time (union of main session and subagents) | median 339 min | D | 5 |
| Plan and plan review | median 25 min | D | 5 |
| Build (L0 lane alone 58-91 min, then 5-7 lanes in parallel) | median 189 min | D | 5 |
| Review and fix rounds | median 147 min | D | 5 |
| Final gate to merge | median 73 min (range 38-180, driven by gate failures) | D | 5 |
| Final gate runs per module | 1, 1, 4, 2, 3 (median 2); 37-130 check-minutes | M | 5 |
| Review rounds per module (ledger) | 4, 4, 3, 2 (median 3.5) | M | 4 |
| Agents per module | about 19 (9-12 builders, 2-4 staff, 1 security, 3-4 plan-side) | M | 6 |
| Output tokens per module | median 2.08 M; builders about 85%, plan side 4-8% | M | 5 |
| Cache-read tokens per module | median 496 M; builders about 87% | M | 5 |
| Human wait | 0 min in every 0.11.0 run (December baseline: 340 min in one stream) | M | 5 |
| Stop hook | 29-33 runs per session, about 0.5 s each, 22-32 s per session, never blocked | M | 5 |
| Main-session Bash calls | 92-140 per session | M | 6 |

Limits of the sample:

- No run used plugin 0.12.0, and no measured run used the plugin's own parent or batch mode: the ERP repository drives module deliveries through its own MODULE-RUN.md, set-status.mjs and final-checks.sh, and batch-state.mjs was never called.
- PreToolUse and PostToolUse hook durations were not recorded (DELIVERYIQ_HOOK_TIMING was unset). The 2026-12-23 audit measured them in a sandbox at 49-81 ms P50.
- Per-subagent wall time is unreliable (subagent transcripts end after the agent), so phases come from the coordinator's timeline.
- No CI wait or PR-comment loop could be measured: every PR was squash-merged minutes after opening.
- Graph node timings in the ledgers are unreliable because nodes are entered after the work is done (finding DW-07).
- Tokens are output and cache-read only; no money conversion. n = 5 completed runs is too small for a tail percentile.

## 3. Maturity score (41.7 conservative / 52.2 assessed)

Criterion rating 0-5 (0 missing or unsafe, 1 highly inefficient, 2 partial with substantial limits, 3 functional with improvements due, 4 mature and efficient, 5 optimized and operationally verified). Category score = weight x average rating / 5, criteria equal inside a category. Conservative score: criteria with source-only (S) or no (U) evidence earn 0. Assessed score: every criterion at its rating. Evidence coverage: weight share of R and T criteria. Normalized: conservative / covered weight. Every defect is deducted in one criterion only.

| Category | Weight | Avg rating | Conservative | Assessed | Target |
| --- | --- | --- | --- | --- | --- |
| Execution efficiency | 20 | 2.5 | 10 | 10 | 16 |
| Duplication prevention | 15 | 2.67 | 8 | 8 | 13 |
| Agent and skill efficiency | 10 | 2.67 | 1.3 | 5.3 | 8 |
| Loop and recovery efficiency | 10 | 3 | 4.5 | 6 | 8.5 |
| Context and token efficiency | 10 | 2.33 | 2.7 | 4.7 | 8 |
| Testing and review efficiency | 10 | 2.33 | 2.7 | 4.7 | 8 |
| Graph and parallel execution | 10 | 3 | 6 | 6 | 8 |
| Delivery and PR management | 5 | 3 | 2 | 3 | 4.5 |
| Security and reliability | 5 | 2.5 | 2.5 | 2.5 | 5 |
| Maintainability and simplicity | 5 | 2 | 2 | 2 | 4 |
| **Total** | 100 |  | **41.7** | **52.2** | **83** |

### Execution efficiency (20)

| ID | Criterion | Rating -> target | Evidence | Confidence | Basis | Deduction | References |
| --- | --- | --- | --- | --- | --- | --- | --- |
| E1 | Sequential stages are proportional to risk | 3 -> 4 | T | high | One 13-node graph for every run; Fast skips challenge, verify (no runtime criterion) and monitor-pipeline (no CI). Plan and approval are cheap in measured runs (median 25 min). | Every run, even a one-line fix, walks 13 nodes with enter/evidence/complete bookkeeping. | plugins/deliveryiq/scripts/graph-state.mjs:31; plugins/deliveryiq/skills/deliver/SKILL.md:41-58 |
| E2 | Bookkeeping cost per node | 2 -> 4 | R | high | Sandbox: 22 graph-state calls to reach review; each is a separate model turn and Bash tool call (guarded). Real runs record nodes after the fact. | Three to four script calls per node, each a turn; see DW-06 for the output size, DW-07 for the timing. | plugins/deliveryiq/scripts/graph-state.mjs:533-608 |
| E3 | Waiting is event-driven, not polled | 2 -> 4 | R | medium | delivery-events.mjs wait exists, but builders sit in sleep-grep loops 8-12 times per pattern (516a76c3) and CI monitoring is model polling by instruction. | Polling turns on logs and locks; no deterministic CI watcher. | plugins/deliveryiq/skills/deliver/SKILL.md:56; plugins/deliveryiq/scripts/delivery-events.mjs:128 |
| E4 | Measured end-to-end latency | 3 -> 4 | R | medium | Median 391 min per ERP module with 0 human wait, against 1,347 min for one stream in December. Review and fix rounds (147 min) and gate to merge (73 min) are the avoidable share. | About 56% of elapsed time is review, fix and gate after the build. | docs/audits/delivery-performance-audit.md section 4 |

### Duplication prevention (15)

| ID | Criterion | Rating -> target | Evidence | Confidence | Basis | Deduction | References |
| --- | --- | --- | --- | --- | --- | --- | --- |
| D1 | Verification results are reused while fresh | 4 -> 5 | T | high | run --required re-runs only missing, stale or failed checks; scoped inputs and criteria-inherited globs keep unrelated edits from staling a check. | Only registry checks benefit; most real test runs happen outside the registry (D2). | plugins/deliveryiq/scripts/verification-registry.mjs:686-702; plugins/deliveryiq/tests/evidence-scope.test.mjs |
| D2 | One actor runs each check once per head | 1 -> 4 | R | high | M34: the same projects' tests ran three times on one branch (lane runs, pre-gate, full gate) and the per-head gate still reported both registry checks as never run. Sandbox: the Stop gate demands the final merge gate before review. | DW-03 and DW-04. | C:/w/erp-m34/.claude/deliveryiq/tmp/; plugins/deliveryiq/scripts/hook-verify-gate.mjs:122 |
| D3 | Analysis and context are gathered once | 3 -> 4 | R | medium | Context manifest and repo profile exist; shared lane briefs are read once per agent (8-10 lanes), which is a size-times-agents cost, not a repeat inside an agent. | Builders re-read instructions and analogous code by design; the builder brief does not name the manifest. | plugins/deliveryiq/references/context-manifest.md; plugins/deliveryiq/references/handoff-brief.md |

### Agent and skill efficiency (10)

| ID | Criterion | Rating -> target | Evidence | Confidence | Basis | Deduction | References |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A1 | Agent count matches the profile's targets | 2 -> 4 | R | medium | About 19 agents per module against a Critical target of 4-6. Builders are per lane and justified; the review side (2-4 staff, 1 security, re-reviews) and plan side (challenger plus 2-3 experts) are fixed fan-outs. | DW-05 and DW-10. | plugins/deliveryiq/skills/deliver/SKILL.md:30 |
| A2 | Every agent on the path has a unique, consumed responsibility | 3 -> 4 | S | medium | pr-engineer is never invoked by deliver (step 11 is inline); requirements-challenger serves both challenge and plan review in Critical. | One unused agent on the path, one used twice for overlapping work. | plugins/deliveryiq/agents/pr-engineer.md; plugins/deliveryiq/references/task-contract.md:84 |
| A3 | Nested skills add no loops of their own | 3 -> 4 | S | medium | deliver calls review (by reference) and doc-coauthoring (as a skill). doc-coauthoring keeps its own review stage (medium: one reviewer, high: up to two cycles), which the diff review then covers again. | DW-11. | plugins/deliveryiq/skills/doc-coauthoring/SKILL.md:30-35; plugins/deliveryiq/references/adaptive-delivery.md (Documentation) |

### Loop and recovery efficiency (10)

| ID | Criterion | Rating -> target | Evidence | Confidence | Basis | Deduction | References |
| --- | --- | --- | --- | --- | --- | --- | --- |
| L1 | Every loop has a finite bound | 4 -> 5 | T | high | Node attempts, 2 resets per node, stable-signature block, Stop-gate repair limits, nudge cap, batch retries, PARTIAL continuations. | Bounds are finite but multiply (worst case in the loops table). | plugins/deliveryiq/scripts/graph-state.mjs:76-90; plugins/deliveryiq/references/task-contract.md:156-172 |
| L2 | Budgets are consistent and reachable | 1 -> 4 | R | high | Sandbox: one review fix plus one CI fix exhausts verify (2) and review (2) and blocks the run. The Critical profile documents 2 review cycles after the first (3 reviews); the script allows 2. | DW-02. | plugins/deliveryiq/scripts/graph-state.mjs:242-247; plugins/deliveryiq/references/adaptive-delivery.md:23-24 |
| L3 | Repeated failures change the approach | 3 -> 4 | S | medium | failure-analyst on a repeated signature; attempt start refuses a failed hypothesis. Three detectors with thresholds 2, 3 and 3. | DW-14; gate failures are fixed and the whole gate re-run, not reordered (DW-04). | plugins/deliveryiq/scripts/graph-state.mjs:416; plugins/deliveryiq/scripts/hook-verify-gate.mjs:136-150 |
| L4 | Resume keeps completed work and fresh evidence | 4 -> 4 | T | high | Checkpoints, revalidated resume brief, batch release and parked refs; lifetime attempts kept. | None significant. | plugins/deliveryiq/scripts/task-checkpoint.mjs; plugins/deliveryiq/tests/task-checkpoint.test.mjs |

### Context and token efficiency (10)

| ID | Criterion | Rating -> target | Evidence | Confidence | Basis | Deduction | References |
| --- | --- | --- | --- | --- | --- | --- | --- |
| C1 | Instructions load progressively | 3 -> 4 | S | medium | About 57 KB of skill and reference text on a single-task path (task-contract.md alone 21 KB), plus 19 KB for batch or parent. | DW-15. | plugins/deliveryiq/references/task-contract.md |
| C2 | Tool output is compact | 1 -> 4 | R | high | Sandbox: every graph-state call prints the whole state; output grew from 3.2 KB to 6.6 KB per call over 22 calls (107 KB total) with no back-edge. | DW-06. | plugins/deliveryiq/scripts/graph-state.mjs:533-608 |
| C3 | Handoffs are compact and structured | 3 -> 4 | R | medium | Builder and reviewer briefs pass paths, not content; tokens are dominated by builders (85-87%), which is productive work. | Shared briefs re-read by each of 8-10 lanes; acceptable. | plugins/deliveryiq/references/handoff-brief.md |

### Testing and review efficiency (10)

| ID | Criterion | Rating -> target | Evidence | Confidence | Basis | Deduction | References |
| --- | --- | --- | --- | --- | --- | --- | --- |
| T1 | Failures surface before the broad gate | 2 -> 4 | R | high | M32: the gate failed after 9.2 min on 5 Application tests (a 50 s stage) and after 22.6 min on web tests, then passed at 35.4 min. M31: 4 gate runs, 130 check-minutes. | DW-04 (fail-late ordering, part of the same root cause as D2). | unexaro/.claude/deliveryiq/erp-delivery/m32-archive/verification/registry.json |
| T2 | Review depth and re-review are proportional | 2 -> 4 | R | high | Every module: 3 parallel reviewers, 2 fix lanes, at least one re-review, 2-4 rounds; reviewers start before the integration lane finishes, forcing a re-review of it. | DW-05. | plugins/deliveryiq/skills/review/SKILL.md:20-29 |
| T3 | Deterministic checks run before model review | 3 -> 4 | S | medium | Graph order puts test before review, and reviewers are told not to rerun checks. | Lint and type findings still reach reviewers when the registry has only a final gate. | plugins/deliveryiq/references/testing.md:36-44 |

### Graph and parallel execution (10)

| ID | Criterion | Rating -> target | Evidence | Confidence | Basis | Deduction | References |
| --- | --- | --- | --- | --- | --- | --- | --- |
| G1 | Graph state reflects what actually ran | 2 -> 4 | R | high | M34: approval completed 21:04Z, implement entered 02:40:55Z, 14 s after its evidence; metrics show implement 0 min and test 177.7 min (M31). | DW-07. | C:/w/erp-m34/.claude/deliveryiq/events.jsonl |
| G2 | Independent work runs in parallel safely | 4 -> 4 | R | high | 5-7 builder lanes in parallel after the L0 lane; disjoint ownership enforced by completion-guard; reviews parallel. | L0 runs alone 58-91 min; inherent to the dependency. | plugins/deliveryiq/scripts/completion-guard.mjs; plugins/deliveryiq/scripts/lib/batch-plan.mjs |
| G3 | Back-edges invalidate only affected work | 3 -> 4 | T | medium | A back-edge resets destination..failing node and marks evidence invalidated; the registry then re-runs only stale checks; review re-review can be a localized self-review. | Review evidence is re-required even for a CI lint fix; attempts are charged (DW-02). | plugins/deliveryiq/scripts/graph-state.mjs:300-322 |

### Delivery and PR management (5)

| ID | Criterion | Rating -> target | Evidence | Confidence | Basis | Deduction | References |
| --- | --- | --- | --- | --- | --- | --- | --- |
| P1 | One PR per batch or parent; reuse on resume | 4 -> 5 | R | high | Each measured module delivered one merged PR; #257 normalizes live to one open task with 6 completed children skipped; batch-state refuses a second PR number. | Plugin parent mode itself not exercised live. | plugins/deliveryiq/references/batch-delivery.md (Parent delivery); plugins/deliveryiq/scripts/batch-state.mjs |
| P2 | CI monitoring is deterministic and bounded | 2 -> 4 | S | medium | 30-minute bound, then pause; polling is done by model turns; no CI was waited on in the sample. | DW-09. | plugins/deliveryiq/skills/deliver/SKILL.md:56 |

### Security and reliability (5)

| ID | Criterion | Rating -> target | Evidence | Confidence | Basis | Deduction | References |
| --- | --- | --- | --- | --- | --- | --- | --- |
| S1 | Destructive guard is active, fails closed, few false positives | 4 -> 5 | R | high | Blocked forced worktree removal and DROP/TRUNCATE in real runs, and a direct state edit in this audit. False positive: a read-only cp of state.json is blocked (sandbox and two real runs). | DW-12. | plugins/deliveryiq/scripts/hook-guard.mjs:120-126 |
| S2 | A mandatory independent review cannot be met by older evidence | 1 -> 5 | R | high | Sandbox: after a localized self re-review, a later change that adds [AllowAnonymous] and IgnoreQueryFilters() passes completion with only a self-review. | DW-01. | plugins/deliveryiq/scripts/task-contract.mjs:779-795 |

### Maintainability and simplicity (5)

| ID | Criterion | Rating -> target | Evidence | Confidence | Basis | Deduction | References |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M1 | Each rule is stated once and matches the code | 2 -> 4 | R | high | Review budget in three places that disagree; graph contract says a back-edge invalidates every later node and clears evidence (code: destination..failing node, evidence kept and marked); Stop gate and graph use different stages. | DW-14. | plugins/deliveryiq/references/graph-contract.md:239; plugins/deliveryiq/references/adaptive-delivery.md:24 |
| M2 | Repositories use the plugin path without wrappers | 2 -> 4 | R | high | Every 0.11.0 run copied final-checks.sh and sed-patched the plugin version into it; module runs follow a repo-local MODULE-RUN.md instead of batch-state. | DW-08. | unexaro/.claude/deliveryiq/erp-delivery/final-checks.sh |

## 4. Execution inventory

Paths are relative to `plugins/deliveryiq/` unless they start with `C:/` or a repository name.

| ID | Stage | Component | Source | Trigger | Frequency | Agent / model | Reads | Writes | On failure | Class |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S01 | start | scaffold-repo.mjs verify | skills/deliver/SKILL.md:18 | deliver invocation | once per delivery | main (opus) | adapter, scaffold manifests | none | blocks write stages | always |
| S02 | start | repo-profile.mjs refresh | skills/deliver/SKILL.md:18 | deliver invocation | once per delivery; recomputes stale sections only | main | manifests, CI, Claude config, headings | <state>/profile.json | continue without profile | always |
| S03 | start | task-checkpoint.mjs resume --brief / graph-state.mjs init | skills/deliver/SKILL.md:19 | unfinished state or new goal | once per delivery | main | state.json, checkpoint.json | state.json, events.jsonl | init refuses while a workflow is open | always |
| S04 | start | scope selection (single, batch, parent) | skills/deliver/SKILL.md:20-23 | input shape or --mode | once per delivery | main | arguments | none | n/a | always |
| S05 | start | authorization (permission mode, standing grant) | skills/deliver/SKILL.md:24 | supervised or strict mode | once per delivery | main | contract permission | standing-authorization.json | ask once | conditional |
| S06 | intake | work item read + task-contract.mjs init | skills/deliver/SKILL.md:45 | node intake | once per delivery (per batch in batch mode) | main | issue via gh or MCP | contract.json, task-events.jsonl | fail-retryable, 2 attempts | always |
| S07 | intake | parent: gh GraphQL hierarchy + batch-state.mjs tree/plan | references/batch-delivery.md (Parent delivery 1-4) | --mode parent or issue with sub-issues | once per parent | main | GitHub or ADO | batch/plan | tree fails with a blocker | conditional |
| S08 | analyze | context manifest reuse or repo-analyzer | skills/deliver/SKILL.md:46 | node analyze | once per delivery; agent only for Critical without a fresh manifest | deliveryiq:repo-analyzer (sonnet) or inline | repository | context-manifest.json | 2 attempts | conditional |
| S09 | analyze | verification-registry.mjs discover (+ baseline run) | skills/deliver/SKILL.md:46 | node analyze | once per delivery; baseline only for a pre-existing failure | main | project files, adapter | registry.json | none | always |
| S10 | challenge | readiness check / requirements-challenger / domain experts | skills/deliver/SKILL.md:47 | Standard on ambiguity; Critical always | once; experts once in parallel, at most one resolution round | deliveryiq:requirements-challenger (opus) + experts | contract, manifest | assumptions, questions | needs-human | conditional |
| S11 | plan | inline plan or architect | skills/deliver/SKILL.md:48 | node plan | once (again on fail-replan) | deliveryiq:architect (opus) for Critical | manifest | plan evidence | 2 attempts | always |
| S12 | approve | plan review + graph-state approve | skills/deliver/SKILL.md:49; references/task-contract.md:84 | node approve | once per plan revision | fresh reviewer for medium/high (requirements-challenger or second architect) | contract, plan | reviews, approvals | human approval when the tier needs it | always |
| S13 | implement | implementer (or inline Fast); batch: batch-state next/claim/finish/integrate | skills/deliver/SKILL.md:50 | node implement | per assignment; up to 2 PARTIAL continuations each; again per back-edge | deliveryiq:implementer (sonnet; adapter models.builder) | brief, instructions, code | code, commits, batch handoffs | fail-retryable, 3 attempts | per task |
| S14 | implement | doc-intel.mjs impact -> /deliveryiq:doc-coauthoring update | skills/deliver/SKILL.md:50 | impact needed | once per implement pass when needed | main + doc reviewers per doc risk | diff, docs | docs in the diff | doc-intel check blocks | conditional |
| S15 | implement | task-contract.mjs reassess | skills/deliver/SKILL.md:50 | end of implement | per implement pass | main | diff | contract risk, gates | upgrade only | always |
| S16 | test | verification-registry.mjs affected + targeted tests + run --required | skills/deliver/SKILL.md:51 | node test | per head (again after each back-edge) | main; test-engineer only to write tests | registry, diff | registry results, logs | back-edge to implement, 3 attempts | per revision |
| S17 | verify | skip verify or verification-engineer | skills/deliver/SKILL.md:52 | runtime criteria | per head when runtime criteria exist | deliveryiq:verification-engineer (sonnet) | running app | acceptance evidence | back-edge, 2 attempts | conditional |
| S18 | review | review skill: staff pass, security pass, record, re-review | skills/deliver/SKILL.md:53; skills/review/SKILL.md | node review | per head after a back-edge; re-review per failed review | deliveryiq:staff-reviewer (opus, may nest agents) + deliveryiq:security-reviewer (opus) | range, complete files, consumers | contract reviews, review evidence | back-edge, 2 attempts | per revision |
| S19 | failures | attempt start --hypothesis; failure-analyst on repeated signature | skills/deliver/SKILL.md:54 | any failed node | per failure; analyst once per repeated signature | deliveryiq:failure-analyst (opus) | logs, diff | attempts | blocked; resume --reset-attempts (2 per node) | recovery |
| S20 | submit-pr | run --required --final, gate final, commit, push, PR, read-back, batch delivered | skills/deliver/SKILL.md:55 | node submit-pr | once per final head (again after CI or comment back-edges) | main (pr-engineer not used) | registry, git | branch, PR, batch record | 2 attempts | per PR |
| S21 | monitor-pipeline | poll required checks (model turns), at most 30 min, then pause | skills/deliver/SKILL.md:56 | CI configured | per pushed head | main | provider checks | pipeline evidence | back-edge to implement with log excerpt, 3 attempts | conditional |
| S22 | resolve-review-comments | triage PR comments | skills/deliver/SKILL.md:57 | PR comments | per comment batch; pause while awaiting human review | main | PR comments (untrusted) | replies, review-comments evidence | back-edge to implement, 3 attempts | conditional |
| S23 | update-work-item | link, comment or transition + read-back | skills/deliver/SKILL.md:58 | work item exists | once per delivery | main | provider | work item | 2 attempts | final |
| S24 | termination | task-contract complete + report + delivery-metrics report + cleanup (worktree sweep) | skills/deliver/SKILL.md:64-66 | all nodes pass | once per delivery | main | everything | contract delivered, report | blockers listed | final |
| H01 | hook | PreToolUse Bash\|PowerShell: hook-guard.mjs | hooks/hooks.json:3-14 | every shell call, main and subagents | per tool call (92-140 main-session Bash calls per module, plus every agent's) | hook | command, contract | none | visible; denies destructive | per tool call |
| H02 | hook | PreToolUse Edit\|Write\|NotebookEdit: completion-guard.mjs | hooks/hooks.json:15-25 | every edit | per edit | hook | ownership markers | none | denies edits to another lane's paths | per tool call |
| H03 | hook | PostToolUse Read\|Grep\|Glob\|Edit\|Write: hook-task-state.mjs | hooks/hooks.json:27-38 | every read, search and edit | per tool call; full handler only during exploration nodes or on out-of-scope edits | hook | contract.json, state.json | contract exploration and drift counters | non-blocking, visible | per tool call |
| H04 | hook | PostToolUseFailure Bash\|PowerShell: hook-task-state.mjs (identical-command detector) | hooks/hooks.json:40-50 | failed shell call | per failed call; computes a full code fingerprint | hook | working tree | contract failedCommands | non-blocking | per tool call |
| H05 | hook | PreCompact / SessionStart: checkpoint and resume brief | hooks/hooks.json:52-74 | compaction, startup, resume | per compaction or session start | hook | contract, checkpoint | checkpoint.json | visible | recovery |
| H06 | hook | Stop: hook-stop-gate.mjs (auto-continue) | hooks/hooks.json:76-84 | every main-session turn end | 29-33 per module session (measured) | hook | ledgers, git status | temp nudge counter | fail open | per turn |
| H07 | hook | Stop: hook-verify-gate.mjs (completion gate, final stage) | hooks/hooks.json:85-91; scripts/hook-verify-gate.mjs:122 | turn end with a completion word | per claiming turn after approve | hook | registry, fingerprint | contract loop counters | fail closed within 25 s | per turn |
| H08 | hook | Stop: hook-handoff-reminder.mjs | hooks/hooks.json:92-97 | turn end | per turn | hook | transcript tail | none | silent | per turn |

## 5. Current execution graph

Traced from the scripts' code. Dotted edges are back-edges; every one returns to `implement`.

```mermaid
flowchart TD
  A["/deliveryiq:deliver"] --> S1[scaffold verify + profile refresh]
  S1 --> S2{resume or init graph}
  S2 --> S3{scope}
  S3 -->|parent| P1[gh GraphQL tree -> batch-state tree/plan]
  S3 -->|batch| P2[batch-state plan]
  S3 -->|single| I
  P1 --> I
  P2 --> I
  I[intake: work item + task-contract init] --> AN[analyze: manifest or repo-analyzer; registry discover]
  AN --> CH{challenge}
  CH -->|Fast| SK1[skip]
  CH -->|Std ambiguity / Critical| RC[requirements-challenger + domain experts]
  SK1 --> PL
  RC --> PL[plan: inline or architect]
  PL --> AP[approve: plan review agent + approve --auto or human]
  AP --> IM[implement: implementer per assignment, PARTIAL x2; doc-coauthoring; reassess]
  IM --> TE[test: affected + targeted + run --required]
  TE --> VE{runtime criteria?}
  VE -->|no| SK2[skip verify]
  VE -->|yes| VEN[verification-engineer]
  SK2 --> RV
  VEN --> RV[review: staff + security, re-review]
  RV --> SP[submit-pr: run --required --final, PR]
  SP --> MP{CI?}
  MP -->|yes| POLL[poll checks <= 30 min]
  MP -->|no| RRC
  POLL --> RRC[resolve-review-comments]
  RRC --> UW[update-work-item]
  UW --> END[complete + report + sweep]
  TE -. fail .-> IM
  VEN -. fail .-> IM
  RV -. blocking finding .-> IM
  POLL -. failing check .-> IM
  RRC -. actionable comment .-> IM
  PL -. fail-replan .-> PL
```

## 6. Transitive invocation graph

```mermaid
flowchart LR
  D[deliver skill] --> R[review skill]
  D --> DOC[doc-coauthoring skill]
  D --> SR[scripts: graph-state, task-contract, verification-registry, batch-state, domain-intel, doc-intel, delivery-events, worktree]
  R --> STF[staff-reviewer]
  R --> SEC[security-reviewer]
  STF --> NEST[nested read-only agents]
  DOC --> DREV[doc reviewers by doc risk]
  D --> RA[repo-analyzer]
  D --> RQ[requirements-challenger]
  D --> EXP[domain experts]
  D --> AR[architect]
  D --> PRV[plan reviewer = challenger or architect again]
  D --> IMP[implementer x lanes]
  D --> TEN[test-engineer]
  D --> VER[verification-engineer]
  D --> FA[failure-analyst]
  SR --> FP[codeFingerprint: git add -A to temp index + write-tree]
  H1[Stop: verify gate] --> FP
  H1 --> G[evaluateGate stage final]
  H2[PostToolUseFailure] --> FP
  SR --> G
  IMP --> TT[targeted tests, unrecorded]
  D --> TT2[targeted tests again at test node]
  D --> REQ[run --required]
  H1 -. pulls forward .-> FIN[run --required --final]
  D --> FIN
```

## 7. Duplicate execution matrix

| Operation | Triggering components | Execution count | Label | Necessary count | Duplication type | Evidence | Impact | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Targeted tests of the changed projects | implementer (agent rule), deliver step 7 (affected + targeted), repo pre-gate script | 2-3 per head (M34: lane runs 01:05-01:21Z, pre-gate 02:25-02:27Z, then full gate) | M | 1 per head | EXACT DUPLICATION | C:/w/erp-m34/.claude/deliveryiq/tmp/ (lz-*.trx, pre-test-*.log); gate-cache.json 02:40:58Z both checks never run | Tens of minutes per module; none reusable because none is recorded | Register the focused check per lane and record it; deliver step 7 reuses it instead of re-running |
| Broad final merge gate | submit-pr (run --required --final), Stop verify gate (stage final), repo final-checks.sh retry loop | 1-4 per module (median 2); Stop gate can add one before review | M | 1 on the final head, plus 1 per real fix | NECESSARY REVALIDATION (new heads) + TRANSITIVE DUPLICATION (Stop gate) | M31 4 runs / 130 check-min; M32 3 runs; sandbox Stop gate at review demands merge-gate | 35-38 min per extra run | Stop gate uses per-head until submit-pr; order gate stages cheapest and previously failing first |
| Diff review rounds | review skill (3 parallel passes), fix lanes, re-review, final small-fix round | 2-4 rounds per module | M | 1 + 1 scoped re-review | LOOP DUPLICATION | Ledger review rounds 4, 4, 3, 2; reviewers start before integration lane (f7d15cc5 07:18Z vs 07:28Z) | Median 147 min review and fix | Review only after the last integrate; one staff pass plus security when triggered; re-review the fix range |
| Requirements challenge vs plan review | challenge node (requirements-challenger + experts), approve (fresh plan reviewer, often the same challenger) | 2 passes in Critical | S | 1 fresh-context pass after the plan | SEMANTIC DUPLICATION | skills/deliver/SKILL.md:47-49; references/task-contract.md:84 | One opus agent and 10-20 min per Critical run | In Critical run the challenger once, against the plan, with the experts |
| Documentation review | doc-coauthoring review stage inside implement, then the diff review | 2 when docs are medium risk or above | S | 1 (the diff review) | TRANSITIVE DUPLICATION | skills/doc-coauthoring/SKILL.md:30-35 | One reviewer agent per doc update | Under deliver, doc-coauthoring update runs with review budget 0 |
| Graph state printing | every graph-state call | about 40-60 per run; each prints the whole state | S | compact line | CONTEXT DUPLICATION | Sandbox: 22 calls, 107 KB, 3.2 to 6.6 KB each | About 25-100k tokens of main-context growth per run (E: bytes/4) | Compact output by default |
| Code fingerprint (git add -A to a temp index + write-tree) | graph-state evidence and complete on bound nodes, gate on gated nodes, skip verify, registry run, reassess, review record, Stop gate, failed shell calls | about 20-30 per run | S | once per code state | EXACT DUPLICATION | 445 ms P50 on a 582-file clone (sandbox); gate cache is keyed on the fingerprint | Seconds to a minute per run on an 18k-file repository (E) | Compute once per process; cheap pre-key from HEAD + porcelain status |
| Repeated-failure detection | graph stable signature (2), Stop gate repeated failures (3), identical failed command (3), profile escalation (2nd signature) | 4 mechanisms | S | 1 policy | CONFIGURATION DUPLICATION | graph-state.mjs:416; hook-verify-gate.mjs:136-150; task-hook.mjs; adaptive-delivery.md | Inconsistent stops; maintenance | One threshold in the contract limits; others read it |
| PR procedure | deliver step 11 (inline), submit-pr skill, pr-engineer agent | 3 definitions, 1 used | S | 1 | SEMANTIC DUPLICATION | skills/submit-pr/SKILL.md; agents/pr-engineer.md | Maintenance only | deliver points at submit-pr; retire pr-engineer from the deliver path |
| Shared lane brief reads | each builder lane reads lane-common.md and the plan | 8-10 per module | M | 1 per agent | INDEPENDENT VERIFICATION (context isolation) | history intra.txt | Brief size x agents; acceptable | Keep; keep briefs small |
| Final gate after each fix | fix commit -> new head | per fix | M | per fix, scoped | NECESSARY REVALIDATION | M32 three heads | Justified, but failing stage found late | Keep; reorder stages (cheap and previously failing first) |

## 8. Current versus target execution frequency

| Operation | Current | Target | Category |
| --- | --- | --- | --- |
| Repository profile and scaffold verify | once per delivery | once per delivery; skip when fingerprints unchanged | On relevant input changes |
| Work item and hierarchy fetch | once per delivery / once per parent | once per parent | Once per parent issue |
| Requirements challenge | challenge node + plan review (Critical: twice) | once, against the plan | On high-risk changes only |
| Plan | once per plan revision | same | Once per delivery |
| Targeted tests | 2-3 actors per head | 1 recorded run per head per lane | Once per relevant source revision |
| Required per-head checks | per head, reused when fresh | same | Once per relevant source revision |
| Broad final gate | 1-4 per module, plus possible Stop-gate pull-forward | once on the final head, plus once per fix that touches its inputs | Once per final integration |
| Staff review | 2-4 passes per module across 2-4 rounds | 1 pass after integration + scoped re-review | Once per PR |
| Security review | 1 per module (keyword trigger) | same, when triggered | On high-risk changes only |
| Documentation review | doc-coauthoring review + diff review | diff review only | Once per PR |
| Failure analysis | on repeated signature | same | On failure only |
| Graph bookkeeping | 3-4 calls per node, full JSON each | 1 call per node, compact | Once per node |
| Code fingerprint | 20-30 per run | once per code state | On relevant input changes |
| CI monitoring | model-turn polling up to 30 min | one background watch, one wake | Once per PR head |
| PR creation | once; reused on resume | same | Once per PR |
| Destructive guard | per shell call | same | Mandatory policy enforcement |
| Stop completion gate | per claiming turn, final stage | per claiming turn, stage matching the graph node | Mandatory policy enforcement |
| Worktree cleanup | start, last integrate, landed, sweep | same | Once per delivery |
| Reporting | task report + metrics report | same | Once per delivery |

## 9. Agent and skill disposition

| Agent | Invoked by | Measured | Class | Action | Note |
| --- | --- | --- | --- | --- | --- |
| repo-analyzer | analyze, Critical without a fresh manifest | not seen in module runs (manifest or architect covers it) | CONDITIONAL | RETAIN | Unique; output is the manifest. |
| requirements-challenger | challenge (Critical, Standard on ambiguity) and plan review | 1 per module, with 2-3 domain experts, 14-33 min wall; findings acted on (M34: 10 blocking) | OVERLAPPING | CONSOLIDATE | One pass, against the plan, in Critical. |
| architect | plan (Critical); optional second pass as plan reviewer | 1 per module; most plan-side tokens | ESSENTIAL (Critical) | RETAIN | Do not use as its own plan reviewer. |
| implementer | implement, per assignment | 9-12 per module (repo long-implementer); 85% of output tokens | ESSENTIAL | RETAIN | Productive work; record its focused checks. |
| test-engineer | test, only when tests must be designed | not seen | CONDITIONAL | RETAIN | Keep conditional. |
| verification-engineer | verify, runtime criteria only | not seen | CONDITIONAL | RETAIN | Keep conditional. |
| staff-reviewer | review | 2-4 per module | ESSENTIAL | SIMPLIFY | One pass after integration; scoped re-review. |
| security-reviewer | review, trigger list | 1 per module | CONDITIONAL | RETAIN | Mandatory for security-relevant diffs. |
| failure-analyst | repeated failure signature | not seen | CONDITIONAL | RETAIN | Recovery only. |
| pr-engineer | submit-pr skill and complete-project, not deliver | not invoked by deliver | UNUSED (in deliver) | REMOVE from the deliver path | Deliver does the PR inline; keep only if submit-pr standalone needs it. |
| domain experts (dynamic) | domain-intel brief, Critical challenge | 2-3 per module | CONDITIONAL | CONSOLIDATE with the single plan challenge | Bounded to one round already. |

| Skill | Role | Nested | Action | Note |
| --- | --- | --- | --- | --- |
| deliver | coordinator | review (by reference), doc-coauthoring (invoked) | SIMPLIFY | Point step 11 at submit-pr; state one review budget; compact bookkeeping. |
| review | diff review procedure | staff and security agents | RETAIN | Add the integration barrier and stale-credit fix. |
| doc-coauthoring | documentation in the diff | doc reviewers | CONDITIONALIZE | No own review loop under deliver. |
| submit-pr | PR procedure (standalone) | pr-engineer | CONSOLIDATE | Single PR definition for both entry points. |
| plan, analyze, challenge, test, verify, implement | standalone entry points | their agents | RETAIN | deliver does not invoke them; no transitive duplication found. |
| resume, handoff | recovery | none | RETAIN | Recovery only. |

## 10. Hook and guard disposition

| Hook | Frequency | Cost | Security | False positives | Overlap | Action | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| hook-guard (PreToolUse shell) | every shell call in every agent | about 55 ms P50 (2026-12-23 sandbox) | mandatory | blocks a read-only cp of state.json (R) | none | ENHANCE | Treat a copy source as read. |
| completion-guard (PreToolUse edit) | every edit | about 53 ms | lane ownership | none seen | none | RETAIN |  |
| hook-task-state (PostToolUse) | every read, search and edit | about 49 ms; prefiltered | none | drift notices on legitimate scope growth | none | RETAIN | Already cheap when not exploring. |
| hook-task-state (PostToolUseFailure) | every failed shell call | one full code fingerprint (about 0.45 s on 582 files; more on large repos, E) | none | n/a | graph stable signature, Stop gate repeated failures | SIMPLIFY | Key on HEAD + status, not a full fingerprint. |
| PreCompact / SessionStart | per compaction or session start | small | none | n/a | none | RETAIN |  |
| hook-stop-gate (auto-continue) | every turn end (29-33 per module) | about 0.5 s with the other Stop hooks | none | n/a | none | RETAIN |  |
| hook-verify-gate (Stop) | every claiming turn after approve | fingerprint + gate, under 25 s budget | completion integrity | blocks mid-run claims on the final stage (R) | graph gated nodes | ENHANCE | Use per-head until the graph reaches submit-pr. |
| hook-handoff-reminder (Stop) | every turn end | small | none | n/a | none | RETAIN |  |

Trigger amplification (downstream executions per trigger):

| Trigger | Downstream | Ratio | Label | Verdict |
| --- | --- | --- | --- | --- |
| One main-session shell call | 1 guard process | 1.0 | S | acceptable (about 55 ms) |
| One graph-state call | 1 guard + 1 script + 0-2 fingerprints + full state print | up to 2 fingerprints per call | S | simplify output and fingerprint reuse |
| One claiming turn end | 3 Stop hooks; verify gate computes a fingerprint and the final gate | 3.0 processes | M (29-33 runs per session) | acceptable cost; wrong stage |
| One blocking review finding | implement + test + verify + review re-entered; registry re-runs stale checks only | 4 nodes, 1 attempt charged on each | R | scope fine, attempt charging wrong (DW-02) |
| One failing CI check | implement..monitor-pipeline re-entered (6 nodes), final gate, PR update | 6 nodes | R | review re-entry for a CI fix needs only a localized self re-review |
| One failed shell call | 1 full code fingerprint | 1.0 | S | use a cheaper key |

## 11. Loop and recovery analysis

```mermaid
flowchart TD
  IM[implement max 3] --> TE[test max 3]
  TE -->|fail| IM
  TE --> VE[verify max 2]
  VE -->|fail| IM
  VE --> RV[review max 2]
  RV -->|blocking| IM
  RV --> SP[submit-pr max 2]
  SP --> MP[monitor max 3]
  MP -->|failing check| IM
  MP --> RRC[comments max 3]
  RRC -->|actionable| IM
  IM -.-> PART[PARTIAL continuation x2 per assignment]
  RV -.-> RR[re-review: localized self or independent]
  ST[Stop verify gate: 3 blocks, 2 no-progress, 3 same failure] -.-> BLK[contract blocked]
  IM -->|attempts used| BLK2[workflow blocked -> resume --reset-attempts, 2 per node]
```

| Loop | Entry | Exit | Maximum | Repeats | Escalation |
| --- | --- | --- | --- | --- | --- |
| Builder PARTIAL continuation | builder returns PARTIAL | COMPLETE or 2 continuations | 3 builders per assignment | builder context | budget-exceeded procedure |
| Test-fix (test -> implement) | required check fails | per-head gate passes | test 3, implement 3 lifetime attempts | stale checks only | same signature twice: blocked, failure-analyst |
| Review-fix (review -> implement) | blocking finding | passing review on current code | review 2 lifetime attempts (profile says 1-3) | implement, test, verify, review | blocked; reset with reason |
| CI-fix (monitor -> implement) | required CI check fails | checks green | monitor 3, but submit-pr 2 and review 2 run out first | implement..monitor-pipeline | blocked |
| Comment-fix (comments -> implement) | actionable PR comment | comments addressed | 3, but review 2 runs out first | implement..resolve-review-comments | blocked |
| Stop completion gate | completion claim with failing or stale gate | gate passes | 3 blocks, 2 no-progress, 3 same failure | model turn | contract blocked + checkpoint |
| Auto-continue | turn ends with an open ledger | milestone, question, pause, stall | 5 nudges per milestone | turn | stops nudging |
| Batch task retry | task partial or failed | finish accepted | maxTaskAttempts 3, retries 2 | assignment | task blocked, dependents deferred |
| Attempt reset | workflow blocked on budget | resume --reset-attempts | 2 resets per node | node budget | replan or human |
| Repo final-checks.sh (ERP wrapper) | heavy-lock timeout | gate result | repo-defined | final gate | repo-defined |

**Worst case.** Static bound on implement entries with no resets: 3 (implement maxAttempts). With 2 resets per node: 9 implement entries, each up to 3 builders per assignment (PARTIAL x2), so up to 27 builder contexts per assignment in the worst case. Review entries: 2, or 6 with resets. In practice the run blocks earlier: the second back-edge from review, CI or comments exhausts verify or review (sandbox), so a run with one review fix and one CI fix needs a manual reset.

## 12. Context and token efficiency

| Source | Size | Loaded | Progressive disclosure |
| --- | --- | --- | --- |
| deliver SKILL.md | 10.5 KB | every run (main) | yes, references on demand |
| task-contract.md | 21.4 KB | almost every run (risk, gate, loops) | no: permission and standing sections irrelevant in autonomous or unrestricted mode |
| graph-contract.md | 9.1 KB | every run (outcomes, back-edges) | partly |
| batch-delivery.md | 19.4 KB | batch and parent runs | yes |
| review SKILL.md + handoff-brief.md | 7.9 KB | every run with review | yes |
| git-safety, security, heavy-jobs, context-manifest, cleanup | 8.1 KB | every run | yes |
| graph-state output | 3-7 KB per call, 40-60 calls (sandbox growth) | main context, cumulative | no: biggest avoidable main-context growth |
| Agent definitions | 1.2-2.8 KB each | per agent spawn | n/a |
| Shared lane brief + plan | repo-specific | per builder lane (8-10) | n/a (isolation) |
| Builder work | about 85% output / 87% cache-read tokens | builder contexts | productive |

Measured per module: 2.08 M output and 496 M cache-read tokens (median). Builders dominate. Orchestration-side waste that can be removed (graph JSON, extra review rounds, plan double pass, doc review, CI polling) is estimated at 5-12% of tokens (E: review side about 8-10% of output measured as reviewer agents, half of the rounds avoidable; graph JSON about 25-100k tokens of main context per run).

**Orchestration overhead.** Method: Classify each measured phase of the coordinator timeline: build lanes and the first review, first gate and plan are productive; review rounds beyond the first scoped re-review, gate runs that failed on a stage that could have run first, and duplicated test runs are avoidable coordination. Parallel lanes are counted once on the critical path (busy-time union), never summed. Result (D/E): About 20-30% of the 391-minute median is avoidable critical-path time (D, from: review and fix 147 min of which about half is extra rounds; gate to merge 73 min of which failed early-stage gate runs are about 20-40 min). Not computed per run; n = 5.

## 13. Testing and review analysis

| Command | Trigger | Scope | Frequency | Recorded in registry | Note |
| --- | --- | --- | --- | --- | --- |
| Lane focused tests (repo dotnet/web test filters) | implementer | lane projects | per lane | no | Evidence lost; re-run later |
| pre-gate.sh (repo) | coordinator before final gate | builds + filtered tests of the same projects | once per head | no | Duplicate of lane runs |
| pre-merge-gate (adapter final gate) | submit-pr via final-checks.sh | full suite (api-test, e2e, web-test) | 1-4 per module, 35-38 min each | yes | Fails late on cheap stages |
| web-lint-changed | test node | changed web files | per head | yes | The only per-head registry check in M34 |

| Review aspect | Current | Assessment |
| --- | --- | --- |
| Reviewers per module | 2-4 staff + 1 security in parallel | Above the 'one staff pass' rule for Standard; justified as Critical for ERP finance modules, but two staff passes on the same range overlap |
| Timing | reviewers start before or with the integration lane | Forces a re-review of the integration lane (M33, M24, M31, M32, M34) |
| Rounds | 2-4 | Rule of two corrections exceeded in 2 of 4 runs |
| Re-review | independent re-review after fixes | Localized self re-review would satisfy most; but the localized credit is sticky (DW-01) and must be fixed first |
| Finding quality | real blocking findings fixed each round | Keep independent review for finance and tenant isolation; consolidate the staff passes |

## 14. Parent issue delivery

Representative issue Kairos-Business-Solutions-PH/kairos-erp#257. Read 2026-12-25 with one GraphQL query (24.7 KB). batch-state.mjs tree: 8 issues, 6 completed (skipped), 1 informational, 1 pending task #347 with 11 candidate criteria; needs: one item asks for a decision (needs-human) and paths must be added from the code.

| Capability | Status | Evidence | Note |
| --- | --- | --- | --- |
| Recursive discovery | pass | R: live tree, 3 levels |  |
| Completed children not redone | pass | R: 6 skipped |  |
| Decisions routed to the user | pass | R: needs lists the decision item |  |
| Dependency-aware scheduling, parallel disjoint children | pass (fixtures) | T | Not exercised live: real runs use the repo's MODULE-RUN.md |
| Single-writer integration | pass (fixtures) | T |  |
| Per-child lifecycle avoided (no child review, PR or CI) | pass | T + R (module runs: one review cycle, one PR per module) |  |
| Targeted child verification, consolidated parent verification | partial | R | Child checks are not recorded in the registry, so the parent re-runs them (DW-04) |
| Exactly one PR | pass | T + R | batch-state delivered refuses a second PR number |
| Safe resumption | pass (fixtures) | T |  |
| Issue closure after merge | pass by design | T | Closing keywords only; DeliveryIQ never closes items itself |

Parent delivery does not repeat full child lifecycles: one plan, one contract, one review, one gate, one PR. It can reliably produce exactly one PR (script-enforced). The remaining waste is verification evidence lost between child and parent, and review rounds.

## 15. Critical path

```mermaid
flowchart LR
  A[plan + plan review\n25 min] --> B[L0 lane alone\n58-91 min]
  B --> C[5-7 parallel lanes\nbuild total 189 min]
  C --> D[3 reviewers in parallel]
  D --> E[2 fix lanes]
  E --> F[re-review x1-2\nreview+fix 147 min]
  F --> G[final gate 35-38 min per run\n1-4 runs]
  G --> H[merge\ngate to merge 73 min]
```

Tokens and time diverge: builder lanes hold about 85% of tokens but run in parallel; review rounds and gate re-runs are cheap in tokens and expensive in elapsed time.

## 16. Native capability comparison (installed 2.1.346)

| Custom | Native alternative | Available | Parity | Benefit | Risk | Recommendation |
| --- | --- | --- | --- | --- | --- | --- |
| delivery-events.mjs wait + model CI polling | Bash run_in_background with gh pr checks --watch; Monitor tool | yes (session tools) | full for CI waits | one wake instead of polling turns | low | REPLACE CI polling; keep delivery-events for batch events |
| batch worktrees (worktree.mjs, workspaces) | EnterWorktree / Agent isolation: worktree | yes | partial: no ownership marker, lane disjointness, safe sweep | less code | high | RETAIN custom |
| graph-state + task contract | Plan mode, TodoWrite-style tasks, Workflow tool | yes | none for evidence-bound gates | n/a | high | RETAIN; simplify output |
| Stop auto-continue | background sessions (--bg), ScheduleWakeup / loop | yes | partial | small | medium | RETAIN |
| checkpoint / resume brief | --resume / --continue, compaction | yes | partial: no revalidation of evidence | n/a | medium | RETAIN |
| agent report contracts | --json-schema structured output (print mode only) | print mode only | not for in-session subagents | n/a | n/a | DEFER |
| destructive guard | permission deny rules, sandbox | yes | partial: no intent parsing, no per-agent read-only shell | n/a | high | RETAIN; complement with deny rules |
| repo wrapper final-checks.sh (lock-timeout retry) | none needed | n/a | n/a | remove wrapper | low | Move the retry into verification-registry (deterministic) |

## 17. Every step challenged

| Step | Why it exists | Classification | Note |
| --- | --- | --- | --- |
| scaffold verify + profile refresh | detect drift, keep facts fresh | RETAIN | Cheap, incremental |
| init / resume | one ledger per goal | RETAIN |  |
| intake + contract | criteria mapped to checks | RETAIN |  |
| analyze | manifest reused by later nodes | CONDITIONALIZE | Already conditional; name the manifest in builder briefs |
| challenge | find ambiguity before coding | CONSOLIDATE | With plan review in Critical |
| plan | increments, tests, rollback | RETAIN |  |
| approve (plan review) | independent check of the plan | CONSOLIDATE | One fresh pass covers challenge and review |
| implement | the work | RETAIN | Record focused checks |
| doc-coauthoring under implement | docs in the same diff | SIMPLIFY | No own review |
| reassess | risk from the real diff | RETAIN |  |
| test: targeted again + run --required | per-head proof | SIMPLIFY | Reuse recorded focused runs; do not re-run targeted tests |
| verify | runtime criteria | RETAIN | Already conditional |
| review | independent correctness and security | SIMPLIFY | After integration; one staff pass; scoped re-review |
| submit-pr final gate | broad suite once | ENHANCE | Cheap stages first; retry lock timeouts in the registry |
| monitor-pipeline | required CI | REPLACE | Background watch |
| resolve-review-comments | human review | RETAIN |  |
| update-work-item | traceability | RETAIN |  |
| graph bookkeeping per node | evidence ledger | SIMPLIFY | One call per node, compact |
| Stop verify gate | no false completion | ENHANCE | Stage per graph node |
| PostToolUseFailure fingerprint | identical-command detection | SIMPLIFY | Cheap key |
| pr-engineer agent | PR handling | REMOVE | From the deliver path |

## 18. Findings

| ID | Severity | Category | Title | Action | Effort | Confidence |
| --- | --- | --- | --- | --- | --- | --- |
| DW-01 | P1 | Security and reliability | An old localized-fix credit satisfies the independent review requirement for later sensitive changes | ENHANCE | S | high |
| DW-02 | P1 | Loop and recovery efficiency | Lifetime node attempts are shared by every loop, so two ordinary fixes block the run | SIMPLIFY | M | high |
| DW-03 | P1 | Duplication prevention | The Stop gate judges mid-run claims against the final gate and pulls the broad suite forward | ENHANCE | S | high |
| DW-04 | P1 | Testing and review efficiency | The same tests run two or three times per head outside the registry, and the broad gate finds cheap failures last | CONSOLIDATE | M | high |
| DW-05 | P1 | Testing and review efficiency | Review runs 2-4 rounds per module and starts before integration finishes | SIMPLIFY | S | medium |
| DW-06 | P2 | Context and token efficiency | Every graph-state call prints the whole state | SIMPLIFY | S | high |
| DW-07 | P2 | Graph and parallel execution | Nodes are recorded after the work, so the ledger's timings and order are wrong | SIMPLIFY | M | high |
| DW-08 | P2 | Maintainability and simplicity | Repositories wrap the final gate in their own retry script with a version-patched plugin path | REPLACE | M | high |
| DW-09 | P2 | Execution efficiency | Waiting is done by polling turns: CI by the model, logs and locks by sleep loops | REPLACE | S | medium |
| DW-10 | P2 | Agent and skill efficiency | Critical planning runs the challenger twice and agent counts exceed the profile targets | CONSOLIDATE | S | medium |
| DW-11 | P2 | Agent and skill efficiency | The nested documentation skill runs its own review before the diff review covers the same docs | CONDITIONALIZE | S | medium |
| DW-12 | P2 | Security and reliability | The guard blocks read-only copies of state files, and the model retries | ENHANCE | S | high |
| DW-13 | P3 | Execution efficiency | The full code fingerprint is recomputed 20-30 times per run | SIMPLIFY | S | high |
| DW-14 | P3 | Maintainability and simplicity | Loop limits and back-edge rules are stated in several places that disagree | CONSOLIDATE | S | high |
| DW-15 | P3 | Context and token efficiency | A 21 KB reference loads for nearly every run, mostly for sections the run does not use | SIMPLIFY | S | medium |
| DW-16 | P3 | Agent and skill efficiency | The PR procedure is defined three times and the agent is unused by deliver | CONSOLIDATE | S | high |

### DW-01 — An old localized-fix credit satisfies the independent review requirement for later sensitive changes

| Field | Detail |
| --- | --- |
| Severity / category / stage | P1 / Security and reliability / review |
| Component | task-contract.mjs completionBlockers |
| Current behavior | completionBlockers accepts any earlier passing review with localizedFix=true. A later self re-review of a change that adds an authorization attribute and a query-filter bypass is recorded as needsIndependent, yet completion is still allowed. Passing diff reviews are also not checked against the final code fingerprint at completion. |
| Expected behavior | Only the latest passing diff review counts, it must be on the current fingerprint, and a non-localized change after the last independent review requires a new independent review. |
| Invocation chain | deliver step 9 -> review skill step 7 -> task-contract review -> task-contract complete (Termination) |
| References | plugins/deliveryiq/scripts/task-contract.mjs:779-795; plugins/deliveryiq/scripts/task-contract.mjs:666-715 |
| Evidence | R: sandbox 'sticky' repo: high tier (src/auth), independent fail, localized self pass, then [AllowAnonymous] + IgnoreQueryFilters() with a self pass (needsIndependent recorded); complete lists no review blocker. |
| Root cause | The credit is computed with passed.some(...) over all history instead of the latest review. |
| Frequency | per delivery with a failed independent review followed by more than one fix |
| Time impact | none |
| Token impact | none |
| Reliability impact | A mandatory control can be met by stale evidence. |
| Security implications | Authorization or tenant-isolation changes can ship with self-review only, if the model does not follow the skill text. |
| Recommended solution | Use the latest passing diff review; require review.fingerprint equal to the current fingerprint; localized credit valid only if no later review recorded needsIndependent. |
| Alternatives | Bind review evidence in the graph (already fingerprint-bound) and make completion read it. |
| Trade-offs | An extra independent re-review when a late fix is sensitive; that is the intent. |
| Effort | S |
| Dependencies | none |
| Acceptance criteria | The sandbox sequence above makes complete fail with the independent-review blocker; existing localized-fix test still passes. |
| Confidence | high |

### DW-02 — Lifetime node attempts are shared by every loop, so two ordinary fixes block the run

| Field | Detail |
| --- | --- |
| Severity / category / stage | P1 / Loop and recovery efficiency / loops |
| Component | graph-state.mjs node budgets |
| Current behavior | Each back-edge re-enters implement..failing node and charges one lifetime attempt on each. One blocking review finding plus one failing CI check exhausts verify (2) and review (2); the run blocks and needs resume --reset-attempts. The Critical profile documents 3 reviews and the Fast profile 1; the script allows 2 for every profile. |
| Expected behavior | Budgets per loop cause and per profile: a CI or comment fix does not consume review-fix budget, and the script enforces the profile's documented review cycles. |
| Invocation chain | deliver steps 7-13 -> graph-state complete fail-retryable -> routeFailure -> invalidateRange -> enterNode budget check |
| References | plugins/deliveryiq/scripts/graph-state.mjs:76-90; plugins/deliveryiq/scripts/graph-state.mjs:242-247; plugins/deliveryiq/scripts/graph-state.mjs:300-322; plugins/deliveryiq/references/adaptive-delivery.md:23-24 |
| Evidence | R: sandbox 'cascade': after review fail + CI fail, attempts implement 2, test 2, verify 2, review 2; entering verify then review raises 'exhausted its 2 attempts'. |
| Root cause | Attempt counters are per node lifetime and are not reset when a node passes and is later re-entered by another loop. |
| Frequency | per delivery with more than one back-edge (2 of 5 measured modules had 4 review rounds) |
| Time impact | A blocked run waits for a manual reset; unattended runs stop. |
| Token impact | Reset turns and re-briefing |
| Reliability impact | Unattended delivery stops on routine fixes. |
| Security implications | none |
| Recommended solution | Count attempts per entry since the node last passed, keyed by back-edge cause; derive review limit from the profile budget; keep lifetime counts for reporting. |
| Alternatives | Raise maxAttempts for verify and review to 3-4. |
| Trade-offs | Slightly more retries before escalation; the stable-signature block still stops repeats. |
| Effort | M |
| Dependencies | none |
| Acceptance criteria | Sandbox: review fix + CI fix + comment fix completes without a reset; a third identical review failure still blocks; profile budgets enforced in tests. |
| Confidence | high |

### DW-03 — The Stop gate judges mid-run claims against the final gate and pulls the broad suite forward

| Field | Detail |
| --- | --- |
| Severity / category / stage | P1 / Duplication prevention / verification |
| Component | hook-verify-gate.mjs |
| Current behavior | After approve, any turn ending with a completion word ('implemented', 'tests pass') is judged with stage final. With an adapter final gate, it blocks at the review node and tells the model to run run --required --final, which runs the broad merge gate before review; the review fix then makes it stale and it runs again at submit-pr. Each block also consumes one of 3 repair attempts. |
| Expected behavior | Stage per-head while the graph is before submit-pr; final from submit-pr on. |
| Invocation chain | Stop -> hook-verify-gate evaluateVerifyStop -> evaluateGate(stage final) |
| References | plugins/deliveryiq/scripts/hook-verify-gate.mjs:122; plugins/deliveryiq/scripts/graph-state.mjs:26 |
| Evidence | R: sandbox 'stopgate': per-head unit passed, graph at review, message 'Implemented the change and the unit tests pass' -> decision block, merge-gate never run, counter 1/3. Not observed blocking in the measured sessions (Stop gate never blocked). |
| Root cause | The hook hardcodes the final stage. |
| Frequency | per claiming turn between implement and submit-pr |
| Time impact | One extra broad gate (35-38 min in ERP) when it fires |
| Token impact | Gate turns |
| Reliability impact | Repair budget consumed by a non-failure |
| Security implications | none |
| Recommended solution | Map graph.currentNode to GATE_STAGE as graph-state does. |
| Alternatives | Ignore claims before submit-pr. |
| Trade-offs | None. |
| Effort | S |
| Dependencies | none |
| Acceptance criteria | Sandbox sequence returns no block at review; a claim at submit-pr with a missing final gate still blocks. |
| Confidence | high |

### DW-04 — The same tests run two or three times per head outside the registry, and the broad gate finds cheap failures last

| Field | Detail |
| --- | --- |
| Severity / category / stage | P1 / Testing and review efficiency / verification |
| Component | deliver step 7, implementer, verification-registry, repo pre-gate |
| Current behavior | Builders run focused tests, the coordinator runs targeted tests again at the test node, the repo pre-gate runs them a third time, and none is recorded, so the per-head gate reports the registry checks as never run. The final gate then fails on 50-second stages after 9-23 minutes and is re-run whole. |
| Expected behavior | Each focused check is a registered check with declared inputs, recorded once per head and reused; the final gate runs stages that are cheap or failed last time first. |
| Invocation chain | implementer -> targeted tests; deliver step 7 -> affected + targeted + run --required; submit-pr -> final-checks.sh -> run --required --final |
| References | plugins/deliveryiq/skills/deliver/SKILL.md:51; plugins/deliveryiq/agents/implementer.md; plugins/deliveryiq/references/testing.md:36-44 |
| Evidence | M: M34 tmp/ lz-*.trx 01:05-01:21Z, pre-test-*.log 02:25-02:27Z, pre-merge-gate 02:41-02:54Z; gate-cache 02:40:58Z never run. M32 gate 9.2 / 22.6 / 35.4 min; M31 4 runs, 130 check-minutes. |
| Root cause | Targeted runs have no registry identity; the adapter gate is one opaque command. |
| Frequency | per head, per module |
| Time impact | Measured 37-130 check-minutes of gate per module; about 20-40 min avoidable (E) |
| Token impact | Low (scripts), plus fix turns |
| Reliability impact | Late feedback |
| Security implications | none |
| Recommended solution | Register focused checks per lane (register --inputs); deliver step 7 drops the second targeted run; let adapter gates declare ordered stages and record the failing stage to run first next time. |
| Alternatives | Repo splits pre-merge-gate into several adapter gates. |
| Trade-offs | More registry entries. |
| Effort | M |
| Dependencies | none |
| Acceptance criteria | A delivery records each focused check once per head; checksReused > 0 on the test node; a gate failing on stage X runs X first on the next head. |
| Confidence | high |

### DW-05 — Review runs 2-4 rounds per module and starts before integration finishes

| Field | Detail |
| --- | --- |
| Severity / category / stage | P1 / Testing and review efficiency / review |
| Component | review skill, batch review-plan |
| Current behavior | Each module runs 3 parallel reviewers (2 staff + security), 2 fix lanes and at least one re-review; in 3 of 5 runs a further small-fix round. Reviewers start before or with the integration lane, which forces a re-review of it. |
| Expected behavior | Review starts after the last integrate; one staff pass (per area only when large) plus security when triggered; one scoped re-review of the fix range. |
| Invocation chain | deliver step 9 -> review skill -> staff-reviewer x2 + security-reviewer; fixes -> implement -> re-review |
| References | plugins/deliveryiq/skills/review/SKILL.md:20-29; plugins/deliveryiq/references/batch-delivery.md (Review and validation) |
| Evidence | M: review rounds 4, 4, 3, 2; review and fix median 147 min; f7d15cc5 reviewers 07:18Z, LZ lane 07:28Z, re-reviews 09:14Z and 09:55Z. |
| Root cause | No barrier between integration and review; two staff passes on one range. |
| Frequency | per module |
| Time impact | About 60-80 of 147 min avoidable (E) |
| Token impact | Reviewer and fix-lane tokens (about 8-10% of output, measured share of review agents) |
| Reliability impact | More rounds, more churn |
| Security implications | Keep the security pass and independent review for finance and tenant isolation. |
| Recommended solution | review-plan refuses while any assignment is unintegrated; one staff pass by default; re-review fix range only (after DW-01). |
| Alternatives | Keep two staff passes only for diffs above reviewPartitionLines. |
| Trade-offs | One fewer staff perspective on large modules. |
| Effort | S |
| Dependencies | DW-01 |
| Acceptance criteria | A module run shows at most 2 review rounds and no review before the last integrate event. |
| Confidence | medium |

### DW-06 — Every graph-state call prints the whole state

| Field | Detail |
| --- | --- |
| Severity / category / stage | P2 / Context and token efficiency / orchestration |
| Component | graph-state.mjs printState |
| Current behavior | enter, evidence, complete, skip and approve print the full state JSON, including all evidence; size grows with every call. deliver never passes --compact. |
| Expected behavior | A one-line result by default; full state on request. |
| Invocation chain | deliver every node -> graph-state.mjs <cmd> |
| References | plugins/deliveryiq/scripts/graph-state.mjs:533-608; plugins/deliveryiq/skills/deliver/SKILL.md:43 |
| Evidence | R: 22 calls to reach review printed 3.2 to 6.6 KB each, 107 KB total, without any back-edge; compact status is 1.1 KB. |
| Root cause | Default output mode. |
| Frequency | 40-60 calls per run |
| Time impact | small |
| Token impact | About 25-100k tokens of main-context growth per run (E: bytes/4, longer with real summaries and back-edges) |
| Reliability impact | Context growth, earlier compaction |
| Security implications | none |
| Recommended solution | Print {node, status, currentNode, missing} by default; --full for the state. |
| Alternatives | Document --compact in deliver. |
| Trade-offs | None. |
| Effort | S |
| Dependencies | none |
| Acceptance criteria | Sandbox happy path prints under 10 KB total. |
| Confidence | high |

### DW-07 — Nodes are recorded after the work, so the ledger's timings and order are wrong

| Field | Detail |
| --- | --- |
| Severity / category / stage | P2 / Graph and parallel execution / orchestration |
| Component | graph-state bookkeeping |
| Current behavior | Three to four bookkeeping calls per node, each a model turn. In real runs the coordinator enters implement 14 s after recording its evidence, hours after the work started; metrics show implement 0 min and test 177.7 min. |
| Expected behavior | One call per node transition (complete X and enter next), made when the work starts. |
| Invocation chain | deliver 'For each node: enter, work, evidence, complete' |
| References | plugins/deliveryiq/skills/deliver/SKILL.md:43; C:/w/erp-m34/.claude/deliveryiq/events.jsonl |
| Evidence | M: M34 approval 21:04:16Z, implement evidence 02:40:41Z, node.entered implement 02:40:55Z, evidence recorded twice; metrics M31, M32, M24. |
| Root cause | Bookkeeping is separate from the work and costly enough to be batched by the model. |
| Frequency | per node |
| Time impact | Turns; metrics unusable for bottleneck analysis |
| Token impact | Turns x context |
| Reliability impact | Performance data cannot be trusted |
| Security implications | none |
| Recommended solution | graph-state step <node> --evidence kind=summary ... combining complete and enter next; enter written by the first script that touches the node (registry run, batch claim). |
| Alternatives | Derive node time from events of the work scripts. |
| Trade-offs | One more command shape. |
| Effort | M |
| Dependencies | DW-06 |
| Acceptance criteria | A sandbox run makes one call per node; node durations match work-script events within a minute. |
| Confidence | high |

### DW-08 — Repositories wrap the final gate in their own retry script with a version-patched plugin path

| Field | Detail |
| --- | --- |
| Severity / category / stage | P2 / Maintainability and simplicity / verification |
| Component | verification-registry run, ERP final-checks.sh |
| Current behavior | Every 0.11.0 run copied final-checks.sh and patched 0.10.0 to 0.11.0 with sed; it retries run --required --final on heavy-lock timeouts. Module runs follow MODULE-RUN.md instead of batch-state, so the plugin's parent path has no live use. |
| Expected behavior | The registry retries a lock timeout itself; nothing depends on a version path. |
| Invocation chain | submit-pr -> final-checks.sh -> verification-registry run --required --final |
| References | unexaro/.claude/deliveryiq/erp-delivery/final-checks.sh; plugins/deliveryiq/scripts/lib/heavy-lock.mjs |
| Evidence | M: 63e4163a 04:07:45Z, 3ace7745 17:56:01Z, f7d15cc5 10:12:22Z, 516a76c3 16:43:45Z, 3f24cdc4 02:41:03Z. |
| Root cause | Lock timeout recorded as a failed check; scripts called by cache path. |
| Frequency | per module |
| Time impact | small |
| Token impact | small |
| Reliability impact | Breaks on every upgrade |
| Security implications | none |
| Recommended solution | Treat heavy-lock wait timeout as retryable inside run (bounded); document CLAUDE_PLUGIN_ROOT-relative invocation; offer the repo a migration to batch-state parent mode. |
| Alternatives | None. |
| Trade-offs | None. |
| Effort | M |
| Dependencies | none |
| Acceptance criteria | A lock timeout during run --required --final waits and retries within the check timeout; the ERP wrapper can be deleted. |
| Confidence | high |

### DW-09 — Waiting is done by polling turns: CI by the model, logs and locks by sleep loops

| Field | Detail |
| --- | --- |
| Severity / category / stage | P2 / Execution efficiency / waiting |
| Component | deliver monitor-pipeline, builders |
| Current behavior | CI checks are polled by the coordinator for up to 30 min (no script observes CI); builders run sleep-grep loops on logs 8-12 times per pattern; earlier sessions polled lock status 118-239 times. |
| Expected behavior | One background watch per wait: gh pr checks --watch, heavy-job.mjs wait, or a background test run with notification. |
| Invocation chain | deliver step 12; implementer test runs |
| References | plugins/deliveryiq/skills/deliver/SKILL.md:56-62; plugins/deliveryiq/agents/implementer.md |
| Evidence | M: 516a76c3 sleep loops; ab3b926e 239 lock-status calls (0.10.0); S: no CI watcher in scripts. |
| Root cause | No deterministic waiter for CI; the instruction 'never poll' has no tool behind it. |
| Frequency | per wait |
| Time impact | small |
| Token impact | Each poll turn re-reads the context (cache-read) |
| Reliability impact | Timeouts mis-read as failures |
| Security implications | none |
| Recommended solution | deliver step 12: run gh pr checks <pr> --required --watch in the background (or the Monitor tool); builders run long tests in the background and wait for the notification. |
| Alternatives | Add a ci watch subcommand to delivery-events. |
| Trade-offs | Provider-specific command (ADO equivalent needed). |
| Effort | S |
| Dependencies | none |
| Acceptance criteria | A CI wait costs at most two coordinator turns. |
| Confidence | medium |

### DW-10 — Critical planning runs the challenger twice and agent counts exceed the profile targets

| Field | Detail |
| --- | --- |
| Severity / category / stage | P2 / Agent and skill efficiency / planning |
| Component | deliver steps 3-5, task-contract plan review |
| Current behavior | Critical runs requirements-challenger at challenge, then a fresh plan reviewer that is again the challenger (or a second architect). Measured modules use about 19 agents against a 4-6 target; the target ignores builder lanes, so it cannot be checked. |
| Expected behavior | One fresh challenge of the plan, with the domain experts, in one round; profile targets that count review and plan agents separately from builder lanes. |
| Invocation chain | deliver step 3 -> challenger + experts; step 5 -> plan review -> challenger |
| References | plugins/deliveryiq/skills/deliver/SKILL.md:30-33; plugins/deliveryiq/references/task-contract.md:84 |
| Evidence | M: 3-4 plan-side agents per module, 14-33 min; S: double definition. |
| Root cause | Challenge and plan review were specified separately. |
| Frequency | per Critical delivery |
| Time impact | 10-20 min (E) |
| Token impact | One opus agent |
| Reliability impact | none |
| Security implications | none |
| Recommended solution | Critical: challenge node is skipped into a single plan-review pass that includes the challenger's checklist and the expert briefs. |
| Alternatives | Keep both only when the plan changes the spec. |
| Trade-offs | Requirements challenged after the plan, not before; the architect still reads the contract. |
| Effort | S |
| Dependencies | none |
| Acceptance criteria | A Critical sandbox run records one plan-side challenger invocation. |
| Confidence | medium |

### DW-11 — The nested documentation skill runs its own review before the diff review covers the same docs

| Field | Detail |
| --- | --- |
| Severity / category / stage | P2 / Agent and skill efficiency / implement |
| Component | doc-coauthoring under deliver |
| Current behavior | deliver runs /deliveryiq:doc-coauthoring update at the end of implement. That skill reviews medium-risk docs with one reviewer and high-risk docs with up to two cycles; the diff review then reviews the same files. adaptive-delivery claims it adds no review loop, but the skill text does not say so. |
| Expected behavior | Under deliver the skill writes and checks (doc-intel check) only; the diff review is the one review. |
| Invocation chain | deliver step 6 -> doc-intel impact -> doc-coauthoring -> doc reviewers |
| References | plugins/deliveryiq/skills/doc-coauthoring/SKILL.md:30-35; plugins/deliveryiq/references/adaptive-delivery.md (Documentation) |
| Evidence | S |
| Root cause | Rule stated in the reference, not in the skill. |
| Frequency | per delivery needing docs |
| Time impact | One reviewer agent |
| Token impact | One reviewer agent |
| Reliability impact | none |
| Security implications | none |
| Recommended solution | Add an in-delivery mode to doc-coauthoring (review budget 0) and pass it from deliver. |
| Alternatives | none |
| Trade-offs | None. |
| Effort | S |
| Dependencies | none |
| Acceptance criteria | doc-coauthoring SKILL.md states the in-delivery rule; deliver passes it. |
| Confidence | medium |

### DW-12 — The guard blocks read-only copies of state files, and the model retries

| Field | Detail |
| --- | --- |
| Severity / category / stage | P2 / Security and reliability / hooks |
| Component | hook-guard.mjs evaluateRecords |
| Current behavior | writtenPaths treats the source of cp as written, so cp .claude/deliveryiq/state.json elsewhere is blocked as forging approval. Real runs hit it twice; one re-sent the same command 4 s later. |
| Expected behavior | Only destinations of cp, mv, redirects and writers count. |
| Invocation chain | PreToolUse -> hook-guard -> evaluateRecords -> writtenPaths |
| References | plugins/deliveryiq/scripts/hook-guard.mjs:120-126 |
| Evidence | R: sandbox guardprobe: cp blocked, cat allowed, redirect blocked. M: 63e4163a 04:49:47Z, f7d15cc5 11:29:52Z / 11:29:56Z. |
| Root cause | Source and destination not distinguished for copy commands. |
| Frequency | occasional |
| Time impact | small |
| Token impact | small |
| Reliability impact | Blocked reads and blind retries |
| Security implications | Fix must keep mv of a state file blocked (mv deletes the source). |
| Recommended solution | In command-intent, mark cp sources as read; keep mv sources as written. |
| Alternatives | none |
| Trade-offs | None. |
| Effort | S |
| Dependencies | none |
| Acceptance criteria | guardprobe: cp allowed, mv and redirect blocked; guard-hardening tests pass. |
| Confidence | high |

### DW-13 — The full code fingerprint is recomputed 20-30 times per run

| Field | Detail |
| --- | --- |
| Severity / category / stage | P3 / Execution efficiency / orchestration |
| Component | verification-registry codeFingerprint |
| Current behavior | Each fingerprint copies the index, runs git add -A over the tree and write-tree. It runs for every bound-node evidence and complete, every gated complete (twice), skip verify, registry run, reassess, review record, Stop claims and failed shell calls. The gate cache is keyed on it, so the cache never saves this part. |
| Expected behavior | One fingerprint per code state per process; a cheap pre-key (HEAD + status porcelain) to reuse it across processes. |
| Invocation chain | graph-state, registry, task-contract, Stop hook, PostToolUseFailure |
| References | plugins/deliveryiq/scripts/verification-registry.mjs:54-83; plugins/deliveryiq/scripts/verification-registry.mjs:557-567 |
| Evidence | R: 445 ms P50 (416-871) on a 582-file clone; ERP repository has 18,109 tracked files (not measured there; writing objects into its store was out of scope). |
| Root cause | No reuse across calls. |
| Frequency | 20-30 per run (S) |
| Time impact | About 10-15 s per run here; more on large repositories (E) |
| Token impact | none |
| Reliability impact | Stop gate's 25 s budget at risk on very large trees |
| Security implications | none |
| Recommended solution | Cache fingerprint keyed by HEAD, index mtime and porcelain status hash in the state dir. |
| Alternatives | none |
| Trade-offs | Cache invalidation must be exact; fall back to full when unsure. |
| Effort | S |
| Dependencies | none |
| Acceptance criteria | A happy-path sandbox run computes at most one full fingerprint per code state. |
| Confidence | high |

### DW-14 — Loop limits and back-edge rules are stated in several places that disagree

| Field | Detail |
| --- | --- |
| Severity / category / stage | P3 / Maintainability and simplicity / loops |
| Component | references and scripts |
| Current behavior | Review budget: profile table 0/1/2 after the first, graph maxAttempts 2, review skill 'bounded by profile'. Repeated failures: graph 2, Stop gate 3, identical command 3. The graph contract says a back-edge invalidates every later node and clears evidence; the code resets destination..failing node and keeps evidence marked invalidated. |
| Expected behavior | One limits table, enforced by the scripts; references link to it. |
| Invocation chain | n/a |
| References | plugins/deliveryiq/references/adaptive-delivery.md:20-27; plugins/deliveryiq/references/graph-contract.md:239; plugins/deliveryiq/scripts/graph-state.mjs:310-322 |
| Evidence | R (DW-02 sandbox) and S |
| Root cause | Rules added in separate releases. |
| Frequency | n/a |
| Time impact | none |
| Token impact | Some instruction text |
| Reliability impact | Model follows the wrong limit |
| Security implications | none |
| Recommended solution | After DW-02, keep the limits in task-contract.md#bounded-loops only; fix the graph-contract sentence. |
| Alternatives | none |
| Trade-offs | None. |
| Effort | S |
| Dependencies | DW-02 |
| Acceptance criteria | A test asserts the documented limits equal the script constants. |
| Confidence | high |

### DW-15 — A 21 KB reference loads for nearly every run, mostly for sections the run does not use

| Field | Detail |
| --- | --- |
| Severity / category / stage | P3 / Context and token efficiency / context |
| Component | references/task-contract.md |
| Current behavior | deliver reads task-contract.md for risk, gate or loop limits, which every run needs; half of it is permission modes and standing authorization that do not apply in autonomous or unrestricted mode. |
| Expected behavior | Permission and standing-authorization text in its own reference, read only in supervised or strict mode. |
| Invocation chain | deliver Start -> task-contract.md |
| References | plugins/deliveryiq/references/task-contract.md:90-130 |
| Evidence | S |
| Root cause | One reference for several concerns. |
| Frequency | per run |
| Time impact | none |
| Token impact | About 2-3k tokens per run, re-read from cache every turn (E) |
| Reliability impact | none |
| Security implications | none |
| Recommended solution | Split the section out. |
| Alternatives | none |
| Trade-offs | One more file. |
| Effort | S |
| Dependencies | none |
| Acceptance criteria | Single-task path loads under 45 KB of skill and reference text. |
| Confidence | medium |

### DW-16 — The PR procedure is defined three times and the agent is unused by deliver

| Field | Detail |
| --- | --- |
| Severity / category / stage | P3 / Agent and skill efficiency / delivery |
| Component | pr-engineer, submit-pr |
| Current behavior | deliver step 11 does the PR inline; submit-pr skill and pr-engineer agent define the same steps; deliver never invokes pr-engineer. |
| Expected behavior | One PR definition; deliver points at it. |
| Invocation chain | deliver step 11 |
| References | plugins/deliveryiq/skills/submit-pr/SKILL.md; plugins/deliveryiq/agents/pr-engineer.md |
| Evidence | S |
| Root cause | Historical. |
| Frequency | n/a |
| Time impact | none |
| Token impact | none |
| Reliability impact | Drift |
| Security implications | none |
| Recommended solution | deliver step 11 links submit-pr's steps; keep pr-engineer only if a standalone path needs it. |
| Alternatives | none |
| Trade-offs | None. |
| Effort | S |
| Dependencies | none |
| Acceptance criteria | One file holds the PR steps. |
| Confidence | high |

## 19. Simplified target workflow

```mermaid
flowchart TD
  U[Understand: intake + manifest + risk] --> P{profile}
  P -->|Fast| I1[implement inline]
  P -->|Standard| PL[focused inline plan] --> I2[implementer]
  P -->|Critical| SPEC[architect plan + ONE fresh challenger review incl. domain experts] --> I3[dependency-aware lanes]
  I1 --> V
  I2 --> V
  I3 --> INT[integrate all lanes] --> V
  V[Verify: recorded targeted checks reused; cheap stages first; broad gate once on final head] --> R{review}
  R -->|Fast| SELF[labeled self-review]
  R -->|Std| ONE[one staff pass]
  R -->|Critical or sensitive| TWO[staff + security, after integration]
  SELF --> DLV
  ONE --> DLV
  TWO --> DLV[Deliver: one PR, background gh checks watch, comments, work item]
  V -. failing check .-> FIX[bounded fix, re-run only affected checks]
  R -. blocking .-> FIX
  FIX --> V
```

One configurable graph serves the fast, standard and critical paths; delivery scope (single, batch, parent) is chosen separately by the planner.

| Responsibility | Single owner |
| --- | --- |
| Requirements intake | deliver intake (task-contract init; batch-state tree for parents) |
| Specification and challenge | plan review pass (one fresh context) in Critical; inline otherwise |
| Risk classification | task-contract.mjs (init, reassess) |
| Task scheduling | batch-state.mjs |
| Implementation | implementer lanes |
| Integration | batch-state.mjs integrate (single writer) |
| Verification | verification-registry.mjs (every test run that counts is recorded there) |
| Code review | review skill, after the last integrate |
| Retry policy | graph-state.mjs limits (one table) |
| PR management | submit-pr steps (one definition) run inline by deliver |
| CI monitoring | background provider watch |
| Cleanup | worktree.mjs sweep |
| Reporting | task-contract report + delivery-metrics report |

Do not implement:

- No new agent, skill, hook or guard: every fix above changes an existing component.
- Do not drop the security pass or independent review for finance, authorization or tenant-isolation changes.
- Do not replace the graph or task contract with Plan mode or the Workflow tool: they have no evidence-bound gates.
- Do not replace batch worktrees with native worktree isolation: ownership markers and safe sweep would be lost.
- Do not merge unrelated issues into one PR to save overhead.
- Do not cache verification across code changes beyond declared inputs.
- Do not trim builder context to save tokens: builders are the productive 85%.

## 20. Current versus proposed performance

Current values are measured (M), derived (D) or static (S); every target is an estimate and has not been achieved.

| Metric | Current measured | Proposed target | Expected reduction | Confidence | Basis |
| --- | --- | --- | --- | --- | --- |
| Plan start to merge, per module | 391 min median (M/D) | 300-330 min | 15-25% | medium | Remove about half of review rounds and failed-late gate runs |
| Review and fix | 147 min median (D) | 70-90 min | 40-50% | medium | DW-05 barrier, one staff pass, scoped re-review |
| Gate to merge | 73 min median (D), 38-180 | 45-55 min | 25-40% | medium | DW-04 stage ordering; DW-08 lock retry |
| Final gate runs per module | median 2 (1-4) (M) | 1-2 | up to 50% | medium | Cheap and previously failing stages first; real fixes still re-run |
| Test executions per head | 2-3 (M, M34) | 1 | 50-66% | high | DW-04 registered focused checks |
| Review rounds | 2-4, median 3.5 (M) | 1-2 | about 50% | medium | DW-05 |
| Agents per module | about 19 (M) | 15-16 | 15-20% | medium | One staff pass, one plan-side challenger; builders unchanged |
| Output tokens per module | 2.08 M (M) | 1.85-1.95 M | 5-12% | low | Builders dominate; savings from review and plan sides only |
| Main-context graph output per run | 107 KB to review in sandbox (R); 40-60 calls | under 10 KB | over 90% | high | DW-06 |
| Bookkeeping calls per node | 3-4 (S) | 1 | about 70% | high | DW-07 |
| Stop hook time per session | 22-32 s (M) | same | 0 | high | Already cheap |
| Human wait | 0 (M) | 0 | 0 | high | Already solved |
| CI waiting | unavailable (no CI wait in sample) | background watch, 1-2 turns | unknown | low | DW-09 |
| Worktree overhead | unavailable (repo-local procedure) | n/a | unknown | low | Not measured |
| Runs blocked by budgets on routine fixes | any run with 2 back-edges (R sandbox) | 0 | 100% | high | DW-02 |

### Scenarios

| Scenario | Current | Proposed | Removed | Consolidated | Conditional | Overhead | Verification | Remaining risks |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1. Small localized bug | 13 nodes; challenge skipped; inline implement; before-fix regression run; targeted tests twice (implementer rule + step 7); self-review; final gate; PR; CI poll | Same nodes with one bookkeeping call each; targeted test recorded once; background CI watch | second targeted run, polling turns | bookkeeping | verify, monitor | low | regression check before and after, required checks, final gate once | none new |
| 2. Normal feature (Standard) | inline analyze and plan; independent-preferred plan review agent; implementer; targeted x2 + required; one staff review; Stop gate may pull the final gate forward | inline plan; plan review agent only when files > 5 or contracts change; one recorded targeted run; staff review; per-head Stop gate | early final gate, duplicate targeted run | plan review | plan review agent | medium | required per head, final once, staff review | Less plan scrutiny on borderline tasks |
| 3. Complex cross-domain (Critical) | challenger + experts, architect, plan reviewer (challenger again), lanes, 2 staff + security, 2-4 rounds | architect, one challenger+experts plan review, lanes, review after integration: staff + security, one scoped re-review | second challenger pass, second staff pass, early review | challenge + plan review | per-area review only above the partition size | high but bounded | independent plan and diff review, security pass, final gate | One staff perspective fewer |
| 4. Parent with independent sub-issues | one tree read, one plan, parallel lanes, one review, one PR; child checks unrecorded and re-run | same, with child focused checks registered and reused by the parent run | duplicate child test runs | child and parent evidence | final gate stages | medium | targeted per child, required once per integrated head, final once | Inputs must be declared per child |
| 5. Parent with dependent sub-issues | dependent child waits for integrate; L0 alone 58-91 min | same; review barrier after the last integrate | early review | none | none | inherent | as 4 | none new |
| 6. Multiple unrelated issues | planner splits into batches, one PR each, one graph per batch | same | none | repository analysis reused across batches (already specified) | none | per batch | per batch | Not measured live |
| 7. Failed test needing correction | back-edge to implement; stale checks only re-run; implement and test attempts charged | same, attempts counted per loop | none | none | failure-analyst on repeat | low | affected checks | none |
| 8. Failed review needing correction | back-edge; full test/verify/review re-entry; independent re-review often | fix range re-review (self when localized, credit bound to latest code) | full re-review | none | independent re-review on sensitive fixes | medium | affected checks + scoped review | Depends on DW-01 fix |
| 9. Failed CI | back-edge through review and submit-pr; second back-edge blocks on budgets | same path, CI-fix budget separate; localized self re-review | manual reset | none | independent re-review only if sensitive | medium | CI rerun on the pushed head | none |
| 10. Interrupted delivery and resumption | checkpoint, revalidated brief, batch release, PR reuse | same | none | none | none | low | stale evidence re-run only | Ledger timings unreliable (DW-07) |

## 21. Production-readiness verdict

**READY FOR CONTROLLED INTERNAL USE.** The score sits in the FUNCTIONAL BUT INEFFICIENT band because this framework weighs efficiency heavily. Readiness is judged separately. Real module deliveries finish unattended with one PR each and no human wait, and the guard and gates work. It is not production ready while a mandatory independent review can be satisfied by an older localized-fix credit (DW-01, a security-control gap), two routine fixes block an unattended run (DW-02), and about a quarter of elapsed time goes to repeated tests, late-failing gates and extra review rounds.

Missing evidence:

- A run on plugin 0.12.0.
- Any live run of the plugin's own parent or batch mode (batch-state.mjs); real module runs use a repo-local procedure.
- CI wait and PR-comment loops (all PRs merged within minutes).
- Per-call hook timing in real runs (DELIVERYIQ_HOOK_TIMING unset).
- Fingerprint cost on the 18k-file ERP repository.
- Azure DevOps intake live.
- Small and Standard single-task deliveries after remediation (the sample is all Critical module work).
- Tail latency: n = 5.

## 22. Direct answers

1. **What is the actual maturity score of deliver?** 41.7 / 100 conservative (R and T evidence only), 52.2 as assessed; evidence coverage 81.7% of the weight, normalized 51. Level: FUNCTIONAL BUT INEFFICIENT.
2. **Is the workflow over-engineered?** Partly. The graph, contract and registry are justified and cheap; the excess is in repetition around them: tests run 2-3 times per head, 2-4 review rounds, two plan-side challenges, full-state printing and 3-4 bookkeeping calls per node.
3. **What is its actual execution critical path?** Plan and plan review (25 min) -> L0 lane alone (58-91 min) -> parallel lanes (build 189 min total) -> 3 reviewers -> fix lanes -> re-reviews (147 min) -> final gate, 1-4 runs of 35-38 min -> merge (73 min from gate). Median 391 min, measured on 5 modules.
4. **Which steps are executed unnecessarily?** The coordinator's second targeted test run (step 7), the repo pre-gate, the second staff pass, reviews started before integration, the doc-coauthoring review under deliver, the second challenger pass in Critical, and model-turn polling.
5. **Which steps are triggered more than once?** Targeted tests (2-3 per head), the final gate (1-4 per module), diff review (2-4 rounds), the code fingerprint (20-30 per run), graph bookkeeping (3-4 calls per node).
6. **Which components cause transitive duplication?** hook-verify-gate (final stage pulls the broad gate forward), doc-coauthoring (own review under deliver), the implementer rule plus deliver step 7 (targeted tests twice), the ERP final-checks.sh wrapper around the final gate.
7. **Which agents should be removed or consolidated?** Consolidate the two Critical challenger passes into one plan review; one staff pass instead of two on one range; remove pr-engineer from the deliver path. Keep implementer, architect, security-reviewer and the conditional agents.
8. **Which skills should be removed or consolidated?** None removed. doc-coauthoring gets an in-delivery mode without review; deliver step 11 and submit-pr share one PR definition.
9. **Which hooks and guards cause unnecessary execution?** The Stop verify gate (wrong stage), the guard's cp false positive, and the PostToolUseFailure full fingerprint. Per-call hooks are otherwise cheap (about 0.5 s per turn for Stop).
10. **Which loops multiply execution overhead?** Review-fix rounds (each re-enters implement, test, verify, review) and final-gate re-runs after fixes; budgets are shared across loops, so the second back-edge blocks the run (DW-02).
11. **Which stages unnecessarily restart after failures?** A CI or comment fix re-enters review and charges its attempt; a gate failure re-runs the whole 35-minute gate from the start; tests are not restarted unnecessarily (registry re-runs only stale checks).
12. **Where is the most context and token waste?** Builders use 85-87% of tokens, which is productive. Removable waste: extra review rounds and reviewers (largest), plan double pass, full graph JSON in the main context (25-100k tokens per run, E), polling turns. Estimated 5-12% of tokens in total (E).
13. **Which tests are unnecessarily repeated?** Focused tests of the changed projects: builder run, coordinator targeted run and repo pre-gate on the same head (M34), none recorded. Cheap gate stages that fail after long ones.
14. **Which reviews overlap?** Two staff passes on the same range; reviews of the integration lane started before it finished; doc review then diff review; challenge then plan review in Critical.
15. **Which steps should execute once per delivery?** Scaffold verify and profile refresh, intake and contract, analysis and manifest, plan, plan review, final gate on the final head, PR creation, work-item update, report, cleanup.
16. **Which steps should execute only when relevant inputs change?** Required checks (already, by declared inputs), focused checks once recorded, the code fingerprint, repo profile sections, risk reassessment.
17. **Which steps should become conditional?** Plan review agent in Standard (only with > 5 files or contract changes), the second staff pass (only above the review partition size), doc review under deliver (never), the security pass (already by trigger), verify and monitor (already).
18. **Which steps can safely execute in parallel?** Independent lanes with disjoint paths (already), staff and security review passes (already), domain experts with the challenger, the background CI watch alongside comment triage.
19. **Which custom mechanisms can be replaced with native Claude Code capabilities?** Only waiting: CI polling by a background gh checks watch or the Monitor tool, and builder sleep loops by background runs. Graph, contract, registry, worktree lifecycle and guard have no native equivalent with the same guarantees.
20. **Does parent issue delivery unnecessarily repeat complete child lifecycles?** No. One plan, contract, review, gate and PR per parent; completed children are skipped (live #257: 6 of 8 skipped). The only per-child waste is unrecorded child test evidence that the parent re-runs.
21. **Can parent delivery reliably produce exactly one PR?** Yes by script: plan --mode parent never splits, and batch-state delivered refuses a second PR number. Measured module runs each produced one merged PR, though through a repo-local procedure, not batch-state.
22. **What is the smallest effective target workflow?** Understand (intake, manifest, risk) -> Implement (inline, one builder, or lanes) -> Verify (recorded focused checks reused, broad gate once, cheap stages first) -> Review (self, one staff pass, or staff + security after integration) -> Deliver (one PR, background CI watch). One configurable graph, not three workflows.
23. **What are the highest-value improvements?** DT-01 (stale review credit), DT-03 (per-loop budgets), DT-04 and DT-05 (one recorded test run per head, ordered gate stages), DT-06 (review after integration, one staff pass), DT-02 (Stop gate stage).
24. **What should be implemented first?** Phase 1: DT-01, DT-02, DT-03, DT-04, DT-07, DT-13: small, testable, and they fix correctness or stop the largest repetition.
25. **What should not be implemented?** New agents, skills, hooks or guards; dropping security or independent review for sensitive changes; replacing the graph, contract or worktree lifecycle with native features; merging unrelated issues into one PR; trimming builder context.
26. **What is the realistic target maturity score?** 83 if every target rating is reached and verified (level PRODUCTION READY); about 75 is realistic after Phases 1 and 2 with one measured run.
27. **What performance improvements are supported by evidence?** Measured: human wait went from 340 min to 0; module median 391 min; review and fix 147 min; 1-4 gate runs of 35-38 min; tests run 2-3 times per head. The proposed 15-25% elapsed reduction is an estimate from removing measured repetition, not a measurement.
28. **What evidence is still missing?** A 0.12.0 run; a live batch-state parent or batch run; CI and comment loops; real hook timing; small and Standard single-task runs after remediation; fingerprint cost on the large repository; Azure DevOps live; tail latency (n = 5).
