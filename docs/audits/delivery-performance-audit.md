# DeliveryIQ delivery performance and bottleneck audit

- Date: 2026-12-12. Subject: `plugins/deliveryiq` at asterweave `main` 2b24015 (installed as plugin 0.9.0), as used in the ERP repository (worktrees `C:/w/erp-accounting`, `C:/w/erp-hr`, and the `/deliver` worktrees of the main checkout).
- Method: read-only. Four bounded discovery passes (skills and references; agents, hooks, scripts and gates; global and repo configuration; historical runs from ledgers and transcripts), then spot checks of the highest-impact claims against the code. No benchmark, build or test was run for the audit.
- Labels used for every number: **M** measured from ledgers or transcripts, **D** arithmetic on measured numbers, **E** estimate, **H** hypothesis, **U** unknown.
- Working evidence (not committed): `audit-skills.md`, `audit-agents-gates.md`, `audit-config.md`, `audit-metrics.md` and the transcript scripts under `out/`, in the audit session's scratchpad.

Paths without a prefix are relative to `plugins/deliveryiq/`. `erp:` means the ERP worktree `C:/w/erp-accounting`.

---

## 1. Executive summary

Delivery is slow mainly because of waiting and repeated validation, not because of implementation. In the best-instrumented run (the accounting stream, session dabf1d06), the builders worked about **202 of 1,347 elapsed minutes (15%, D)**. The rest went to:

1. **Waiting for a human** (340 min of gaps ended by a human message, M). The cause is DeliveryIQ classing nearly every ERP task as high risk, plus permission prompts on ledger setup and worktree commands.
2. **Re-running validation that was still valid** (85 check runs, 100.6 check-minutes, api-build ×5, full web suite ×4 across 7 heads, M). The causes:
   - `run --required` ignores freshness.
   - Very broad always-inputs make checks stale.
   - Any failure re-runs the whole tail.
   - Two gate systems (the DeliveryIQ registry and the repo's pre-merge gate) cover the same ground.
3. **Machine contention and lost sessions.** Low-memory kills of gates (~296 min paused, M), a dead session (205 min, M), and three lock mechanisms that ignore each other.
4. **Full-solution test runs in one-task delivery** (≥392 min over 38 runs in the November `/deliver` population; test commands P50 36.8 min per task, M).
5. **Agent fan-out and review-fix rounds.** 10–14 agents for a medium task. 0 of 3 review rounds came back with no fixes (M). An independent re-review is forced after any failed review.

The plugin also has **correctness defects** that make delivery slower and the gates weaker:

- Evidence recorded before a fix can satisfy a node after the fix.
- A graph that hits its attempt limit cannot be resumed.
- The Stop gate lets the turn through when it times out (fails open), and blocks turns that are only waiting on a background job (observed twice in the audit session).
- The scope-drift hook records files outside the repository and rewrites the live contract.
- `batch-state landed` cannot record a batch whose PR branch is not the plan base (observed on 2026-12-12).

**Current delivery efficiency score: 41 / 100** (see "Scores"). The overall direction:
- Make validation freshness-aware and dependency-scoped.
- Classify risk from the actual diff.
- Take human approval off the default path for work the owner has already authorised.
- Enforce one machine-wide heavy-job lock in the plugin.
- Fix the correctness defects.

None of this lowers the mandatory security, tenant-isolation, data-integrity or branch rules.

**Estimated improvement (E, assumptions in section 14):**
- Accounting-stream-shaped work: elapsed time per landed task down **45–60%**.
- One-task `/deliver` work: P50 task time down **30–40%**.
- Tokens per landed task down **35–50%**.

---

## 2. Current delivery architecture

| Layer | What exists | Evidence |
|---|---|---|
| Entry skills | `deliver` (coordinator), `feature-implement`, `bug-fix`, `implement`, `plan`, `analyze`, `challenge`, `test`, `verify`, `test-verify`, `review`, `submit-pr`, `complete-project`, `handoff`, utilities | `skills/*/SKILL.md` |
| Agents | repo-analyzer, requirements-challenger, architect, implementer, test-engineer, verification-engineer, staff-reviewer, security-reviewer, pr-engineer, failure-analyst (orphan), orchestrator (orphan), scaffold-architect/auditor | `agents/*.md` |
| State | task contract (`contract.json`), workflow graph (`graph-state`), batch plan (`batch-state`, `batch-plan`), verification registry (`registry.json` + logs), checkpoints, handoff | `scripts/*.mjs` |
| Hooks | PreToolUse guard; PostToolUse on Read/Grep/Glob/Edit/Write (task state, exploration budget, drift); Stop: auto-continue + completion gate | `hooks/hooks.json:25-37`, `scripts/hook-*.mjs` |
| Repo overlay (ERP) | `erp:.claude/deliveryiq.json` (8 repo gates), registry with 25 targeted checks, `profile.json`, stream `machine-rules.md` | `erp:.claude/deliveryiq.json:6-80` |
| Repo's own workflow | `/implement`, `/deliver` (5–10 parallel `claude -p` sessions), `verify-release-local.sh` pre-merge and release gates, `hooks/guard.ps1` on every tool call, `hooks/verify.ps1` at Stop, rules files, repo reviewers (`code-reviewer`, `security-auditor`), specialists | `erp:.claude/commands/implement.md`, `erp:.claude/skills/deliver/SKILL.md`, `erp:infrastructure/scripts/verify-release-local.sh` |
| Global | `~/.claude/CLAUDE.md` (model rules), `long-implementer`/`long-reviewer`, memory index, ~140 skills and ~300 deferred tools from unrelated plugins and servers | `~/.claude/` |

**Three orchestrators can drive the same repository:** repo `/implement`, repo `/deliver` and `deliveryiq:deliver`. No file says which wins. DeliveryIQ's own `profile.json` flags this as `multiple-orchestrators` (high). The accounting stream ran DeliveryIQ, and the repo's pre-merge gate is still owed on top.

---

## 3. Actual workflow execution diagram (from code, not docs)

```
session start ─► SessionStart hooks (global: aws toolkit update ≤60 s, every session)
   │
   ▼
deliver (coordinator, loads ~37 KB mandatory + ≤60 KB conditional instructions)
   │  task-contract init ── risk = regex over text + paths (task-contract.mjs:76-78)
   │                        ERP words (invoice, ledger, payment, permission, migration…) ⇒ HIGH
   │                        HIGH ⇒ human plan approval + independent plan review + diff review + security
   ▼
analyze ─► repo-analyzer agent ─► context manifest
   ▼
challenge (only skippable node, graph-state.mjs:24) ─► requirements-challenger (+ domain experts)
   ▼
plan ─► architect agent (re-reads files the analyzer read) ─► plan reviewer agent ─► ⏸ HUMAN APPROVAL
   ▼
batch-state plan/start/claim ─► implementer agent × assignments (maxParallel 2, but heavy jobs serialise)
   ▼
test ─► test-engineer agent ─► verification-registry run --required   (re-runs ALL, sequential)
   ▼
verify ─► verification-engineer agent (builds + launches app again) ─► registry gate (again)
   ▼
review ─► staff-reviewer + security-reviewer (keyword-triggered ⇒ almost always)
   │        any finding ─► back-edge to implement ─► invalidateRange(test…monitor) ─► re-run everything
   ▼
submit-pr ─► pr-engineer ─► registry gate (again) ─► push / PR
   ▼
monitor-pipeline (mandatory node; CI is disabled in this repo)
   ▼
[repo rule] verify-release-local.sh --pre-merge (~1,306 s avg, overlaps the registry)

Hooks around every step:
  PostToolUse(Read|Grep|Glob|Edit|Write) ─► node hook-task-state (loads ~3-4k lines, may rewrite contract.json under a 3 s lock)
  Stop ─► hook-stop-gate (auto-continue ≤25) + hook-verify-gate (fingerprints whole tree, ls-tree 13,962 files, 20 s timeout, fail-open)
       + repo verify.ps1 (whole-solution Debug build + tsc, takes no lock)
```

Bounds on the back-edges: implement may be entered at most 3 times, review 2 times, verify 2 times, and the same failure signature twice blocks (`graph-state.mjs:43-56, 331-343`).

---

## 4. Historical performance baseline

Sample: 11 sessions plus the full November `/deliver` population (136 transcripts, 109-task ledger).

| Run | Measure | Value | Label |
|---|---|---|---|
| Accounting stream (dabf1d06, module 241) | Elapsed / active | 1,346.7 / 441.8 min | M |
| | Builder time (batch ledgers) | ~202 min (15% of elapsed) | M / D |
| | Fix builders / reviews / planning agents | 93 / 87 / 60 agent-min | M |
| | Human-approval waits; dead session; low-memory pause (may overlap) | 340; 205; ~296 min | M |
| | Registry: check runs, check-minutes, failures, heads | 85, 100.6, 1, 7 | M |
| | Same check across heads | api-build ×5, web-test (full suite, 316 s) ×4 | M |
| | Tokens | 1.73 M output, 209 M cache-read, 12.0 M fresh + cache-create | M |
| | Per landed task (2) | 0.86 M output, 105 M cache-read | D |
| | Progress cron | 102 fires, 56 "nothing changed", 50.6 M cache-read (53% of main-thread cache reads) | M |
| | Batch B1 / B2 start → landed | 308 / 283 min | M |
| HR stream (92ffce5f, PR 267) | Elapsed; builder share of start → landed | 637.7 min; 210.7 of 576 min (37%) | M / D |
| | Gate | killed 3× for low memory, then 1 test failure | M |
| | Per task | 375 k output, 40.6 M cache-read | D |
| November `/deliver` one-task runs | Task wall time P50 / P95 | 62.9 / 166.2 min (108 tasks) | M |
| | Active P50 / P95 (53 tasks with complete transcripts) | 50.2 / 112.5 min | M |
| | Test-command time P50 / P95 | 36.8 / 76.6 min (≤68% of active, upper bound) | M |
| | Unfiltered full test runs per task P50 / P95 | 5 / 12 | M |
| | Full-solution `dotnet test` | ≥392 min over 38 runs; single runs of 96, 82, 81 min | M |
| | Output tokens P50; cache-read P50 | 63 k; 15.2 M | M |
| | Tasks needing > 1 session | 65 of 108 | M |
| | Review passed first time | ~66% (23 of 68 requested changes; regex-based) | D |
| Repo pre-merge gate | Average over 43 runs | 1,306 s (api-test 642, e2e 360, web-test 324) | M |

**Derived ratios:**
- **Implementation to overhead:** 15 : 85 in the accounting stream; 37 : 63 in the HR stream (D).
- **First-pass success:**
  - Accounting registry gate green on 6 of 7 heads.
  - HR gate failed its first run.
  - 0 of 3 accounting review rounds came back with no fixes (7, 8 and 12 items; 1 High).
- **Rework share:** in accounting, fix builders took 93 of 295 builder-minutes (32%, D).

**Unknown:**
- Hook wall time per call.
- Why the accounting session died.
- The cause of a 49-min reviewer stall in the HR stream.
- How main-thread time splits between implementation and validation in one-task runs.
- Money cost.

---

## 5. Critical-path analysis

Critical path of a batch in the accounting stream (B1, 308 min start → landed):

```
challenge+plan agents (~60 agent-min)
  → ⏸ human plan approval (single gaps up to 137.8 min)
    → builders (serialised by heavy-job lock; maxParallel 2 ineffective)
      → registry run --required, sequential (~17 min per full run; 17.8 / 26.9 / 8.2 min on consecutive heads)
        → reviews (staff ×2 + security, ~87 agent-min)
          → fix builders (~93 agent-min) → whole-tail invalidation → registry again
            → ⏸ human "yes" to push
              → [owed] repo pre-merge gate (~22 min) and EF drift check (killed twice)
```

**Top five contributors to latency** (ranked by measured minutes):

| # | Contributor | Measured | Main cause |
|---|---|---|---|
| 1 | Waiting for human approval or permission prompts | 340 min (acct); 173 min in one DeliveryIQ deliver session (104 on one `git worktree add`) | HIGH risk ⇒ human plan approval; push approval; permission prompts on ledger/worktree commands |
| 2 | Low-memory kills of gates, then idle until the owner returned | ~296 min (acct); 3 kills (HR) | No plugin-enforced heavy-job lock; three inconsistent locks; Stop hook builds without a lock |
| 3 | Full-suite / full-solution testing | ≥392 min / 38 runs; P50 36.8 min per task | Unit command `dotnet test <slnx>` in `profile.json`; specialists' "done" criterion; `references/stack-rules/dotnet.md:33-36`; `web-test` = whole suite |
| 4 | Lost session and lost builder | 205 min | Session death (cause U); builder work not resumable |
| 5 | Review → fix → full re-validation rounds | 87 + 93 agent-min + repeated registry runs | Whole-tail invalidation; forced independent re-review; non-blocking findings fixed anyway |

Agent time and wall time differ: subagents overlapped only where the lock allowed, so the measured wall time is close to the sum of the serialised heavy jobs plus the waits.

---

## 6. Skill inventory and classifications

| Skill | Class | Evidence / reason |
|---|---|---|
| deliver (15.9 KB) | KEEP + OPTIMIZE | The whole file loads on every run. The batch, cleanup and "keep delivery fast" sections, and restated sub-skill text, should load on demand. `deliver:36` ("one task … no extra agent") conflicts with steps `:53-66`. |
| feature-implement | OPTIMIZE | Thin router. Loads `references/contribution.md`, most of which is audit and civic material (`:21-48`); only the scope table `:5-15` is relevant. |
| implement | MERGE into the implementer agent and deliver step 6 | `deliver` never invokes it (`deliver:58` restates it); reachable only through feature-implement. |
| plan | OPTIMIZE / MERGE | `deliver:56` bypasses it and calls architect directly. Plan review is specified three times (`plan:28`, `deliver:57`, `references/task-contract.md:81`). |
| analyze | KEEP | Writes the context manifest, the main reuse mechanism. |
| challenge | CONDITIONAL | Run only for medium or high risk by diff, or a confirmed business-domain ambiguity. Expert rounds are already bounded. |
| review | KEEP | The single review gate. Remove the duplicate trigger list at `deliver:61`. |
| test | OPTIMIZE | In `deliver`, run the registry as a script. Spawn test-engineer only when coverage is missing. |
| verify | CONDITIONAL | Only for runtime-observable criteria. Today it builds and launches the app for every change (`verify:14`). |
| test-verify | MERGE into test | A wrapper that can mean two extra agents. |
| bug-fix | KEEP | Drop the `contribution.md` load. |
| complete-project | CONDITIONAL | Multi-module work only. 6 references, ~33 KB, read up front (`:14-19`). Worker retries unbounded (`scripts/completion-state.mjs:546-552`). |
| handoff | OPTIMIZE | Loads ~25 KB of references even for a read-only `status`. |
| audit | MERGE with sync | Same `claude-config audit` call (`sync:21`, `doctor:18`). |
| github-task / ado-task | MERGE | Steps 1–8 are near-identical. |
| pr-review | MERGE into review | Only forwards (`:21`). |
| pr-prepare | MERGE into submit-pr | Overlaps `submit-pr` step 4 and `batch-state pr-body`. |
| doc-coauthoring | CONDITIONAL (already so in `deliver:58`) | Review cycles capped at 0/1/2/2. |
| init, sync, doctor, status, resume, daily, retro, repo-audit, issue-triage, contribute, submit-pr | KEEP | Utilities or separate use cases. In submit-pr, step 3 should rely on the registry fingerprint instead of re-running. |

**Context arithmetic (instruction bytes only; tokens ≈ bytes/4, E):**

| Case | Bytes | Approx. tokens | What it includes |
|---|---|---|---|
| A. `feature-implement` alone | 10,430 | ~2.6 k | Mandatory reads only |
| B. A plus referenced files | 53,895 | ~13.5 k | Every reference its sub-skills tell it to read (.NET + TS repo), plus 2 agent definitions |
| C. Inside the delivery workflow | 61,583 | ~15.4 k | B as run within `deliver` |
| D. Batch of 3 medium-risk assignments | 57,974–118,380 | ~14.5–29.6 k | DeliveryIQ text only |

Not counted in these totals:
- The ERP repo context (~4.1 k tokens of always-loaded files, plus 1.2–3.6 k of path rules).
- The harness lists from unrelated plugins (~12–16 k tokens, E).

Both reload in each of the 10–14 agent contexts. A DeliveryIQ builder starts at about 24–36 k tokens and a reviewer at 18–24 k (E).

**Duplicated passages:**
- Security trigger list: `deliver:61` = `review:20`.
- "At most five Low": `review:22`, `references/handoff-brief.md:42`, `agents/staff-reviewer.md:16`, `agents/security-reviewer.md:17`.
- Test-weakening ban: 5 files.
- "Broad suite once": `references/testing.md:40`, `skills/implement:19`, `agents/implementer.md:14`, `references/batch-delivery.md:117`, and the brief at `scripts/batch-state.mjs:596`.
- "Do not stash/reset": 6 files.
- `references/stack-rules/dotnet.md:33-36` proposes `dotnet test <solution>` as a gate, contradicting "broad suite once".

**Whole files loaded for one section:**
- 8 skills link `graph-contract.md#context-manifest`, a 5-line section (`:79-83`), and pull in all 8,646 B.
- `task-contract.md` (15,894 B) carries install, rollback and config text (`:150-172`) into every delivery run.
- `repository-adapter.md:11-15` is CLI-only text, loaded by 11 skills.

---

## 7. Agent efficiency analysis

| Agent | Model / max turns | Invoked from | Assessment |
|---|---|---|---|
| repo-analyzer | sonnet / 25 | `deliver:54`, `analyze:14`, `init:21` | Partly replaceable by `detect-stack`, `repo-profile` and `verification-registry discover`. Conditional on whether a fresh context manifest exists. |
| requirements-challenger | opus / 18 | `deliver:55`, `challenge:11`, `plan:28` | Valuable on ambiguous business work (it found 7 blocking plan items in HR). Conditional. |
| architect | opus / 60 | `deliver:56`, `plan:13` | Re-reads every file the plan names (`agents/architect.md:13`), duplicating repo-analyzer. Should consume the manifest. |
| implementer | sonnet / 120 | `deliver:58`, `complete-project:61` | Keep. Its model conflicts with the owner's "builders use Opus" rule (`~/.claude/CLAUDE.md:5-9`). |
| test-engineer | sonnet / 30 | `deliver:59`, `test:11` | Runs suites, build, lint and coverage, duplicating `run --required`. Spawn only for missing tests. |
| verification-engineer | sonnet / 25 | `deliver:60`, `verify:13` | Builds and runs again (a fourth build). Conditional on runtime-observable criteria. |
| staff-reviewer | opus / 40 | `deliver:61`, `review:13`, retro | Keep; one per diff. |
| security-reviewer | opus / 40 | `deliver:61`, `review:20` | Triggered by keywords, so it runs on almost every ERP task. Trigger it from diff paths and sensitive symbols instead. |
| pr-engineer | sonnet / 25 | `deliver:63-66`, `submit-pr:12` | PR body already comes from `batch-state pr-body`. Pushing and polling are deterministic, so a script would do. |
| failure-analyst | opus / 20 | no skill | Orphan; invoke only on a repeated failure signature, or remove. |
| orchestrator | opus / 60 | no skill | Orphan; duplicates `deliver`. Remove. |

Repo-side overlap:
- The repo `code-reviewer` and `security-auditor` (named by `erp:.claude/commands/implement.md:19,36`) and the global `long-reviewer` are second and third copies of staff-reviewer and security-reviewer.
- `erp:.claude/deliveryiq.json` has no `routing`, so DeliveryIQ uses its own reviewers.

**Minimum effective agents:**

| Profile | Agents |
|---|---|
| Fast | 0–1: the coordinator implements, or one implementer; no reviewer unless a sensitive path is touched |
| Standard | 2–3: implementer, plus one staff reviewer; challenger only on ambiguity |
| Critical | 4–6: analyzer only when no fresh manifest exists, challenger, implementer(s), staff and security reviewers; verification-engineer only for runtime criteria |

Today a medium-risk task runs 10–14 (`deliver:53-66`).

---

## 8. Loop and retry inventory

| Loop | Trigger | Termination / bound | Repeats on each iteration | Verdict |
|---|---|---|---|---|
| Graph back-edge to implement | Failure in test, verify, review, monitor or resolve-comments | implement entered ≤3×, review ≤2×, verify ≤2× (`graph-state.mjs:43-56`) | **Everything after implement**: `invalidateRange` (`graph-state.mjs:259-268`); contract text `references/graph-contract.md:51` | Bounded, but over-invalidates. Invalidate only the stages whose inputs changed. |
| Same failure signature | Repeated failure | Blocks on the second identical signature (`graph-state.mjs:331-343`) | — | Good |
| Exhausted graph | Attempts used up | `resume` does not reset attempts (`graph-state.mjs:392-399`); entering the node blocks again (`:198-203`); only `init --force` gets out | Whole workflow restarts | **P0 defect** |
| Auto-continue (Stop) | Session stops with work open | 25 nudges or 2 stalls (`hook-stop-gate.mjs:34-35`) | One model turn each | Bounded, high. Should not fire while a tracked background job is running. |
| Completion gate (Stop) | Contract not verified | 3 blocks, 2 without progress, 3 identical (`task-store.mjs:16-18`); resets when it passes | Model told to run `run --required` (`hook-verify-gate.mjs:143`), i.e. everything | Bounded. Fires on turns that only wait (observed 2× on 2026-12-12 while the checks it demanded were already running). |
| Review → fix → re-review | Any failed review | An independent re-review must pass (`task-contract.mjs:466-470`); `review/SKILL.md:26` says small fixes need none | Reviewer agents and full registry | **Conflict**. Re-review only for high-risk, non-small fixes. |
| Batch task attempts | Assignment fails | 3 (`batch-plan.mjs:17`), but `retry` resets to 0 (`batch-state.mjs:870`) | Builder | **Effectively unbounded** |
| complete-project worker | Worker fails | No limit (`completion-state.mjs:546-552`) | Worker | **Unbounded** |
| PARTIAL builder restart | Builder returns partial | No cap (`skills/implement:14`) | Builder | **Unbounded** |
| "Attempt or cost limit" | — | Mentioned (`feature-implement:15`, `bug-fix:15`, `contribute:14,29`), defined nowhere | — | **Undefined** |
| monitor-pipeline | PR open | "Bounded timeout" with no value (`deliver:64`, `agents/pr-engineer.md:19`); HR ran `gh pr checks --watch` 92 min while CI is disabled | Polling | **Unbounded**, and pointless when CI is off |
| Progress cron (stream practice, not plugin) | Every 10 min | Session end | A full model turn over the whole context | 53% of main-thread cache reads, 56 of 102 fires "nothing changed" (M). Make it event-driven. |

---

## 9. Gate and guard inventory

Classes: M = mandatory, R = risk-based, C = conditional, A = advisory, X = redundant.

| Gate / guard | Where | Class | Cost | Notes |
|---|---|---|---|---|
| Destructive-command block; ask before push to main/master | `hook-guard.mjs:11-82` | M | Low | Keep. Repo `guard.ps1` duplicates the destructive part (X). |
| External-action consent from contract | `hook-guard.mjs:87-107`, `action-policy.mjs` | C | Low | False positives: read-only `gh api graphql -f` counted as a send (`action-policy.mjs:55`). `gh pr merge` always prompts (`:9`), against the repo's merge-without-asking policy. |
| Write ownership for workers | `completion-guard.mjs:46-88` | C | Low | Keep |
| Exploration budget, scope drift, repeated failure | `lib/task-hook.mjs:83-135` | A | One node process per Read/Grep/Glob/Edit/Write, may rewrite `contract.json` under a 3 s lock (`task-store.mjs:97-121`) | Drift counts paths outside the repo (`lib/task-hook.mjs:100-102`). Observed: the audit's scratchpad files were written into `erp:.claude/deliveryiq/contract.json`; 17 drift events in HR, 11 of them scratchpad. Keeps firing after delivery because the contract stays on disk. |
| Completion gate at Stop | `hook-verify-gate.mjs:53-148` | M / X | Whole-tree fingerprints; `ls-tree -r` (13,962 files) and glob recompilation per file (`glob-match.mjs:15-44`) under a 20 s timeout | **Fails open** on timeout. Duplicates the graph gate. |
| Graph verification gate at test, verify, review, submit-pr | `graph-state.mjs:22,321` | X (×4) | Re-checks the same registry | One check per head is enough. |
| Evidence per node | `graph-state.mjs:225-234` | M (weak) | — | Any text counts, and pre-fix evidence survives a back-edge (`:259-268`): **P0**. |
| Only `challenge` skippable | `graph-state.mjs:24` | M | — | Make verify and monitor-pipeline conditional too. |
| Plan approval by a human; independent plan and diff review | `task-contract.mjs:98-108, 466-470` | R, effectively M in this ERP | Human wait (largest measured sink) | Risk from text keywords (`task-contract.mjs:76`). |
| Acceptance criterion → check or waiver | `verification-registry.mjs:490-497` | M | Low | Keep |
| `run --required` | `verification-registry.mjs:565-567` | M | ~17 min per run here, sequential | Re-executes **fresh** checks too. |
| Freshness inputs | `verification-registry.mjs:78` (`**/*lock*` etc.), `:452` | — | — | `**/*lock*` is case-sensitive and matches 84 ERP files (e.g. `CreateRoomBlockCommand.cs`); editing one stales all 8 repo gates. Criterion checks declare no inputs, so any edit stales them. `inputs: apps/api/**` stales all API checks on any API commit. |
| Batch commit grant | `batch-state.mjs:486` | X | — | Same rule as hook-guard. |
| monitor-pipeline node | `graph-state.mjs:37` | M, X here | Polling | CI is disabled in this repo. |
| Heavy-job lock | — | **Missing** in the plugin | — | Three repo-side locks ignore each other: `C:/w/heavy-job.lock` (stream rules), `C:/w/.full-gate.lock` (`erp:.claude/commands/implement.md:29`, `erp:.claude/skills/deliver/SKILL.md:55`), and a process-name wait (`erp:.claude/rules/delivery.md:7`). |
| Repo `verify.ps1` at Stop | `erp:.claude/hooks/verify.ps1:44-63` | C, expensive | Whole-solution Debug build + whole-app `tsc`, no lock | X for DeliveryIQ runs. |
| Repo pre-merge gate | `erp:infrastructure/scripts/verify-release-local.sh` | M once per task | 1,306 s average | Overlaps the registry's build, lint, typecheck, tests and next build. |
| Repo source guards, ratchets, TenantOwnedModel, EF drift, contract tests | ERP test projects | M / C | Drift check killed twice for memory | Keep. These are the tenant and data-integrity protections. |
| Global SessionStart `aws agent-toolkit update-skill` | `~/.claude/settings.json` | A, unrelated | Up to 60 s per session, including every `/deliver` task session | Remove from delivery sessions. |

Low-risk tasks currently get the same requirements as high-risk ones in this ERP, because the risk regex matches the domain vocabulary, not the diff.

**Consolidated validation policy:**
1. One registry, keyed by check inputs: `run --required` runs only stale checks.
2. The repo's pre-merge gate is registered as the final "broad" check and runs once on the final head. DeliveryIQ treats it as the merge gate, and the per-head registry runs only targeted checks.
3. The graph asks the registry once per head; the Stop gate only reads the cached verdict.
4. Security, tenant-isolation, data-integrity checks and the branch rules stay mandatory regardless of profile.

---

## 10. Testing and build bottlenecks

| Bottleneck | Evidence | Recommendation |
|---|---|---|
| Whole-solution `dotnet test` in one-task delivery | ≥392 min over 38 runs (M). `profile.json` unit command `dotnet test AquityFlow.slnx`. Specialist "done" criteria: `erp:.claude/agents/finance-specialist.md:88`, folio `:95`, integration `:87`, inventory `:70`, pos `:68`, security-specialist `:88`. `references/stack-rules/dotnet.md:33-36` | Targeted filters per changed area; broad suite once, in the final gate |
| Full web suite as a per-head gate | `erp:.claude/deliveryiq.json:62-69` `npm --prefix apps/web test` (~300–316 s, 4 runs on 2026-12-11) vs `erp:.claude/rules/delivery.md:9` | Per head `vitest related`; full suite only in the pre-merge gate |
| Release-mode `api-build` gate separate from Debug test builds | 120–165 s, 5 runs across heads (M); it does not warm the test build (H) | Drop it as a separate gate, or build the configuration the tests use |
| Broad registry filters | `~Accounting`, `~Journal`, `~Procurement`, `~Bill` take 160–290 s each (M) | Map filters to changed namespaces |
| Source guards split into 3 `dotnet test` calls instead of 2 | `audit-config.md` | One call per test project |
| Cold builds | `-m:3 -nodeReuse:false -p:UseSharedCompilation=false` (`erp:.claude/deliveryiq/m241/machine-rules.md:8`) | Allow build-server reuse when memory allows; low memory is the real cause, see below |
| Memory exhaustion | Gate kills: acct ×2 (+ drift check ×2), HR ×3 (M); unrelated Postgres containers left running | One enforced heavy-job lock; stop idle containers before gates; run the drift check inside the gate's lock |
| Repeated environment start | Verify launches the app per change (`skills/verify:14`) | Only for runtime-observable criteria |
| Sequential checks | `run --required` executes in order | Parallel only for checks that do not share a database or build output; most here do, so keep serial but skip fresh ones |

---

## 11. Context and token consumption

- **Main-thread cache reads dominate tokens:** 209 M cache-read vs 1.73 M output in the accounting stream (M). Every turn re-reads the whole context. So the levers are fewer turns (cron, Stop-gate nudges, polling) and shorter contexts (agents with smaller start-up loads).
- **Progress cron:** 50.6 M cache-read (53% of the main thread), 56 of 102 fires with nothing to say (M). Report on events (check finished, batch delivered) instead.
- **Per-agent start-up:** 18–36 k tokens (E), about half of it lists from globally enabled plugins and servers unrelated to the ERP (AWS skills, SEO, SME, Figma, ClickUp, Gmail, Drive). Disable them for delivery sessions, using project-level plugin enablement.
- **Duplicated rules:** "prove a change once" is stated almost word for word in 5 places. Model rules, locks, merge policy and test-DB port are each stated 2–4 ways, and some contradict each other:
  - Test DB: 15435 (`machine-rules.md:11-14`) vs 15433/55440 (`verify-release-local.sh:4,38`).
  - Merging: "merge yourself" (repo `CLAUDE.md`, `implement.md:22`) vs "never merge" (`pr-engineer`, stream rules).
- **Reference granularity:** whole references loaded for single sections (section 6).
- **MEMORY.md:** 4.8 KB index loaded into every subagent, mostly unrelated history.

---

## 12. Ranked bottleneck findings

Savings are per landed task for accounting-stream-shaped work unless stated. All savings are **E** unless marked.

### F1 — Risk classed from text makes every ERP task wait for a human (Severity: Critical for latency)
- **Files:** `scripts/task-contract.mjs:76-78, 98-108, 466-470`; `skills/deliver/SKILL.md:56-57`.
- **Root cause:** risk comes from a keyword regex over the task text and paths. ERP vocabulary (invoice, ledger, payment, permission, migration) always matches, and HIGH requires human plan approval plus independent re-review after any failed review.
- **Evidence:** 340 min of human-ended gaps (M); the live contract has `planApproval: human`.
- **Current:** every ERP task is HIGH.
- **Recommended:**
  - Classify from the planned and actual diff (paths, symbols, migrations, auth attributes).
  - The owner can pre-authorise plan approval per stream or batch. Delivery records the authorisation and proceeds, as the owner's standing decision rule already asks.
  - Human approval remains for destructive migrations, auth model changes and production deploys.
- **Savings:** 60–80% of approval wait (~200–270 min per stream day). Token savings small.
- **Effort:** M. **Regression risk:** Medium (mitigated: the security reviewer is still triggered by sensitive diff paths).
- **Acceptance:**
  - A ledger-only read endpoint is classified Standard.
  - A migration that drops a column is Critical and still asks.
  - The contract records the source of each approval.

### F2 — Validation re-runs fresh checks and over-invalidates (Severity: High)
- **Files:**
  - `scripts/verification-registry.mjs:78, 452, 565-567`
  - `scripts/graph-state.mjs:22, 259-268, 321`
  - `references/graph-contract.md:51`
  - `scripts/hook-verify-gate.mjs:143`
  - `erp:.claude/deliveryiq.json:6-80`
- **Root cause:** `run --required` executes all required checks. `ALWAYS_INPUTS` includes `**/*lock*`. Criterion checks have no inputs. A back-edge invalidates the whole tail. Four graph nodes re-ask the gate.
- **Evidence (M):**
  - 85 check runs, 100.6 check-min.
  - api-build ×5 and full web suite ×4 across 7 heads.
  - Re-gates of 17.8, 26.9 and 8.2 min.
  - Review-fix head 7de8b49a re-ran 26 checks (~2,300 s).
- **Recommended:**
  - `run --required` skips checks whose fingerprint is fresh (`--all` to force).
  - Use exact lockfile names (`package-lock.json`, `packages.lock.json`, `pnpm-lock.yaml`…).
  - Criterion checks inherit the inputs of the checks they map to.
  - Invalidate only nodes whose evidence inputs changed.
  - The Stop gate reads the cached verdict.
- **Savings:** 50–70% of check-minutes (~50–70 min per stream day); fewer turns.
- **Effort:** S–M. **Risk:** Medium (freshness bugs could pass stale results). Mitigate with tree-hash inputs and tests in `tests/verification-registry.test.mjs`.
- **Acceptance:**
  - Editing one accounting handler re-runs only checks whose inputs include it.
  - Editing `CreateRoomBlockCommand.cs` stales nothing outside Booking.
  - `--all` still runs everything.

### F3 — No enforced machine-wide heavy-job lock; memory kills (Severity: High)
- **Files:**
  - The plugin has none.
  - `erp:.claude/deliveryiq/m241/machine-rules.md:3-8`
  - `erp:.claude/commands/implement.md:29`
  - `erp:.claude/skills/deliver/SKILL.md:55`
  - `erp:.claude/rules/delivery.md:7`
  - `erp:.claude/hooks/verify.ps1:44-63`
- **Root cause:** three advisory locks that ignore each other, a Stop hook that builds without one, and parallel sessions or batches.
- **Evidence:** ~296 min paused in acct, 3 kills in HR (M).
- **Recommended:** `run-tests.mjs` and `verification-registry run` acquire one configurable lock (`deliveryiq.json: heavyJobLock`), with stale-lock detection by PID and start time. The repo standardises on it, and `verify.ps1` takes it or is disabled in DeliveryIQ sessions.
- **Savings:** most of the kill-and-wait time (~150–300 min when it happens). **Effort:** S. **Risk:** Low.
- **Acceptance:**
  - Two concurrent `run` calls serialise.
  - A killed holder's lock is reclaimed.
  - No gate starts while `verify-release-local` runs.

### F4 — Broad test commands in one-task delivery (Severity: High)
- **Files:**
  - `references/stack-rules/dotnet.md:33-36`
  - `erp:.claude/deliveryiq/profile.json` (unit command)
  - `erp:.claude/agents/*-specialist.md` (done criteria)
  - `erp:.claude/deliveryiq.json:62-69`
- **Evidence:** ≥392 min over 38 runs; test time P50 36.8 min per task; full runs per task P50 5 (M).
- **Recommended:** the stack rule proposes filtered runs and a single broad run in the final gate. Specialists' done criterion becomes "targeted filters pass", and `web-test` becomes `vitest related`.
- **Savings:** 20–30 min per one-task run at P50. **Effort:** S. **Risk:** Low–Medium (the broad gate still runs once).
- **Acceptance:** a one-task run executes the solution-wide test command at most once.

### F5 — Agent fan-out and duplicated validation agents (Severity: Medium-High)
- **Files:** `skills/deliver/SKILL.md:36, 53-66`; `agents/architect.md:13`; `agents/test-engineer.md`; `agents/verification-engineer.md`; `skills/verify/SKILL.md:14,19`; `skills/submit-pr/SKILL.md:16`.
- **Evidence:**
  - 10–14 agents per medium task.
  - Verification three times.
  - 4 builds on one task path (from the code).
  - 28 subagents in the accounting session (M).
- **Recommended:**
  - The profiles in section 13.
  - A deterministic registry in place of test-engineer runs.
  - verification-engineer only for runtime criteria.
  - architect consumes the manifest.
  - pr-engineer replaced by a script for push, PR body and labels.
- **Savings:** 40–60 agent-min and 20–40% of tokens per task. **Effort:** M. **Risk:** Low–Medium.
- **Acceptance:**
  - A Standard task runs ≤3 agents.
  - Each check is run by exactly one actor per head.

### F6 — Correctness defects in state handling (Severity: High for correctness)
1. Pre-fix evidence survives a back-edge and can pass `verify` (`graph-state.mjs:225-234, 259-268`). Clear evidence on invalidation.
2. `resume` does not reset attempts (`graph-state.mjs:392-399, 198-203`). Add `resume --reset-attempts <node>` with a reason.
3. The Stop completion gate fails open on its 20 s timeout (`hook-verify-gate.mjs`). Cache the verdict per tree hash, so it is fast and fails closed with a clear message.
4. Stop gates block turns that are only waiting on a tracked background job (observed 2× on 2026-12-12). Skip when a registry run or the lock is held.
5. The drift hook records out-of-repo paths and rewrites the live contract (`lib/task-hook.mjs:100-102`; observed on 2026-12-12). Ignore paths outside the repository root.
6. `batch-state landed` requires the plan base and cannot record a batch whose PR branch differs (observed on 2026-12-12 for B1 on `feat/erp-accounting`). Accept `--merged` on the PR's base or head branch.
7. Batch `retry` resets attempts to 0 (`batch-state.mjs:870`), so the limit is unbounded. Keep a total count.
8. Task-state hooks do not fire in batch-worktree sessions (`hook-task-state.mjs:26-35`). Follow the worktree marker.

- **Effort:** S each. **Risk:** Low.
- **Acceptance:** a unit test per defect in `tests/`.

### F7 — Unbounded or undefined loops (Severity: Medium)
- **Loops:** `complete-project` workers; PARTIAL builder restarts; "attempt or cost limit"; monitor-pipeline polling; batch `retry`.
- **Recommended:** one budget table in `references/adaptive-delivery.md`, enforced by `graph-state`/`batch-state` counters; monitor-pipeline skipped when the repo declares CI off.
- **Effort:** S–M. **Risk:** Low.

### F8 — Per-tool-call hooks (Severity: Medium, cost unmeasured)
- **Files:** `hooks/hooks.json:27-37`, `scripts/lib/task-hook.mjs:85`, `scripts/task-store.mjs:97-121`.
- **Root cause:** a node process loading ~3–4 k lines on every Read/Grep/Glob/Edit/Write, in every subagent, even after delivery.
- **Recommended:** exit in <5 ms when no active contract exists (check one small marker first); batch writes; skip Read/Grep/Glob outside the exploration phase.
- **Savings:** U (measure per section 15). **Effort:** S.

### F9 — Polling turns: progress cron and auto-continue (Severity: Medium for tokens)
- **Evidence:** cron 50.6 M cache-read, 56/102 empty (M); auto-continue up to 25 nudges.
- **Recommended:** report on events; cap auto-continue at 5 and skip while a background job is tracked.
- **Savings:** ~25–50% of main-thread cache reads. **Effort:** S (stream practice + `hook-stop-gate.mjs:34-35`).

### F10 — Instruction duplication and over-broad context (Severity: Medium for tokens)
- **Recommended:**
  - Split `task-contract.md` and `graph-contract.md` into small section files.
  - Load the batch and cleanup sections of `deliver` on demand.
  - Replace duplicated passages with a pointer to one reference.
  - Drop `contribution.md` from `feature-implement`/`bug-fix`.
  - Disable unrelated plugins and MCP servers for delivery sessions.
- **Savings:** 30–50% of DeliveryIQ instruction bytes per run (~5–15 k tokens per agent start). **Effort:** M. **Risk:** Low.

### F11 — Conflicting rules between the repo and the plugin (Severity: Medium)
- **Conflicts:** three orchestrators; reviewer routing; merge policy; model choice (plugin implementer `sonnet` vs the owner's Opus rule); test-DB port.
- **Recommended:** `deliveryiq.json` gains `routing` (reviewers), `models` (builder: opus), `mergePolicy` and `heavyJobLock`. The repo names one orchestrator for DeliveryIQ runs.
- **Effort:** S. **Risk:** Low.

---

## 13. Proposed optimized delivery workflow and risk profiles

Risk comes from the **diff and the plan**, not from vocabulary. Inputs:
- Paths: migrations, auth, permissions, tenant filters, money posting, payroll calculation, infrastructure.
- Symbols: `[Authorize]`, policies, `PropertyId` filters, journal posting.
- Data shape: schema changes, destructive operations.

| | Fast | Standard | Critical |
|---|---|---|---|
| Examples | Copy, styling, a non-tenant read, test-only, docs | Ordinary feature in one module | Auth/authz, tenant isolation, financial posting, payroll calc, migrations, sensitive data, infra |
| Planning | None or a 5-line plan in the contract | Plan from manifest; challenger only on ambiguity | Analyzer (if no fresh manifest) + challenger + architect; plan review |
| Approval | None | Owner's standing authorisation recorded | Human approval for destructive migrations, auth model changes, deploys; otherwise standing authorisation |
| Agents | 0–1 | 2–3 | 4–6 |
| Tests | Related tests + source guards | Targeted filters for changed areas + source guards + needed ratchets | Targeted + regression tests for the risk + full pre-merge gate |
| Review | None unless a sensitive path appears (auto-upgrades) | One staff review | Staff + security review; re-review only for non-small fixes in risk areas |
| Final gate | Registry (fresh-aware) | Registry; repo pre-merge gate once per PR | Registry; pre-merge gate once on final head; drift check; migration-safety |
| Budget (default) | 1 build-fix loop, 0 review cycles, 45 min | 2 fix loops, 1 review cycle, 3 h | 3 fix loops, 2 review cycles, 8 h; escalate on second identical failure |

**Budget-exceeded procedure:**
1. Record the reason.
2. Check progress, comparing the signature and the failing check set.
3. Keep the commits and valid evidence.
4. Retry only the affected node.
5. Escalate to the owner with the blocker. Mandatory checks are never skipped.

**Batch delivery:**
- Keep task-level context isolation (separate builders and briefs).
- Run targeted checks per assignment.
- Run the broad gate once per batch head, only when assignments share modules.
- Split the PR when review complexity (files × risk) exceeds one reviewer pass.

---

## 14. Prioritized remediation plan

| P | Item | Findings | Files | Effort |
|---|---|---|---|---|
| P0 | Clear evidence on invalidation; resume with attempt reset; fail-closed cached Stop gate; skip Stop gates while a tracked job runs; ignore out-of-repo drift; `landed` on PR branch; total attempt counter on `retry`; worktree marker in task-state hook | F6 | `scripts/graph-state.mjs`, `scripts/hook-verify-gate.mjs`, `scripts/hook-stop-gate.mjs`, `scripts/lib/task-hook.mjs`, `scripts/batch-state.mjs`, `scripts/hook-task-state.mjs`, `tests/*` | S each |
| P0 | Bound every loop; monitor-pipeline off when CI is off | F7 | `scripts/completion-state.mjs`, `scripts/batch-state.mjs`, `skills/implement/SKILL.md`, `skills/deliver/SKILL.md:64`, `agents/pr-engineer.md:19`, `references/adaptive-delivery.md` | S |
| P1 | Freshness-aware `run --required`; exact lockfile inputs; criterion checks inherit inputs; scoped invalidation; Stop reads cached verdict | F2 | `scripts/verification-registry.mjs`, `scripts/graph-state.mjs`, `references/graph-contract.md:51`, `scripts/hook-verify-gate.mjs` | S–M |
| P1 | Diff-based risk; standing plan authorisation | F1 | `scripts/task-contract.mjs`, `skills/deliver/SKILL.md`, `references/task-contract.md` | M |
| P1 | Plugin heavy-job lock | F3 | `scripts/run-tests.mjs`, `scripts/verification-registry.mjs`, `references/repository-adapter.md`; ERP: `.claude/deliveryiq.json`, `.claude/hooks/verify.ps1`, `.claude/rules/delivery.md`, `.claude/commands/implement.md` | S |
| P1 | Targeted tests by default | F4 | `references/stack-rules/dotnet.md`, `references/stack-rules/*`; ERP: `.claude/deliveryiq.json`, `.claude/deliveryiq/profile.json`, `.claude/agents/*-specialist.md` | S |
| P2 | Profiles and agent minimisation; scripted PR step; verify conditional | F5 | `skills/deliver/SKILL.md`, `skills/test/SKILL.md`, `skills/verify/SKILL.md`, `skills/submit-pr/SKILL.md`, `agents/architect.md`, `agents/test-engineer.md` | M |
| P2 | Repo/plugin config keys: routing, models, mergePolicy, lock | F11 | `schemas/repository-adapter.schema.json`, `references/repository-adapter.md`, `agents/implementer.md` | S |
| P2 | Cheap hooks when no contract is active | F8 | `hooks/hooks.json`, `scripts/hook-task-state.mjs`, `scripts/task-store.mjs` | S |
| P2 | Event-driven progress; auto-continue cap 5 | F9 | `scripts/hook-stop-gate.mjs:34-35`; stream practice | S |
| P3 | Merge/remove skills and agents (sections 6 and 7); split references; drop unrelated plugins for delivery sessions | F10 | `skills/{implement,test-verify,pr-review,pr-prepare,audit,ado-task}`, `agents/{orchestrator,failure-analyst}.md`, `references/{task-contract,graph-contract,contribution}.md` | M |

**Estimated improvement (E):**

| Change | Estimate | Assumption |
|---|---|---|
| P0 + P1 | Accounting-stream elapsed per landed task down 45–60% | Approval waits fall by ≥60%, memory kills stop, check-minutes halve; implementation time unchanged |
| P0 + P1 | One-task P50 down 30–40% (62.9 → ~40 min) | Test time falls from 36.8 to ~15 min |
| All | Tokens per landed task down 35–50% | Driven by fewer main-thread turns and smaller agent start-ups |

These are not measured and must be confirmed by section 16.

---

## 15. Performance measurement strategy

Most numbers above came from transcripts through one-off scripts. Make that cheap and routine:

- **Use the existing ledgers first:** `batch-state metrics`, `events.jsonl`, `task-events.jsonl`, `registry.json` already carry most timestamps.
- **Add three events:**
  - `wait.human.start/end`, around approval and permission prompts (inferred from the contract's pending approval).
  - `job.killed`: a registry run ended without exit status.
  - `node.enter/exit`, with the agent id and token usage from the agent result.
- **One `metrics` command** that reports, per task:
  - elapsed and active time;
  - agent-minutes by role;
  - check-minutes;
  - fresh checks skipped;
  - review rounds and blocking findings;
  - human-wait minutes;
  - tokens (output, cache-read).
- **Hook timing:** each hook appends `{hook, ms}` to a rolling file when `DELIVERYIQ_HOOK_TIMING=1`.

---

## 16. Before-and-after benchmark plan (requires owner approval to run)

1. Freeze three reference tasks from the ERP history, replayed in throwaway worktrees from their original base commits:
   - one Fast (a label or copy fix);
   - one Standard (a single-module read feature, e.g. the #64 ledger inquiry API);
   - one Critical (a control-account posting change like #63).
2. Baseline: run each once with plugin 0.9.0 and record the section 15 metrics. Expected cost: about one working day of machine time, with the heavy-job lock serialising everything.
3. Apply P0 + P1. Rerun the same three tasks on the same machine, with the same containers stopped beforehand.
4. Compare:
   - elapsed time;
   - human-wait minutes;
   - check-minutes;
   - agent count;
   - tokens;
   - first-pass gate result;
   - review blocking findings.
5. Quality guard: the same targeted tests, source guards and pre-merge gate must pass. Any blocking review finding that the old run caught and the new run missed fails the benchmark.

---

## Scores

Scoring criteria:
- 100 = no measured waste and full controls.
- Deduct for measured waste in proportion to its share of elapsed time or tokens.
- Deduct for unbounded loops and correctness defects.
- Award credit for existing mechanisms that work as designed.

| Category | Score | Basis |
|---|---|---|
| Orchestration efficiency | 30 | Implementation 15–37% of elapsed (M); three orchestrators |
| Skill efficiency | 50 | Clear structure and good utilities; 6 merges, wrappers, duplicated text |
| Agent efficiency | 40 | 10–14 agents per medium task; verification ×3; 2 orphans |
| Loop control | 45 | Graph loops bounded and signature-aware; 5 unbounded or undefined loops; non-resumable exhaustion |
| Gate efficiency | 30 | Fresh checks re-run; whole-tail invalidation; 4× graph gate; two gate systems |
| Guard efficiency | 50 | Guards work, but run on every tool call and record false drift |
| Testing efficiency | 30 | Test time up to 68% of active; P50 5 full runs per task |
| Build efficiency | 40 | Release + Debug + verify + Stop builds; cold builds |
| Context efficiency | 45 | Manifest reuse exists; duplicated references; whole-file loads |
| Token efficiency | 35 | Cache reads dominated by polling turns and large agent start-ups |
| Delivery observability | 55 | Rich ledgers and registry; no human-wait, kill or per-node token events |
| Security and quality preservation | 80 | Mandatory guards, source scans, independent reviews and evidence mapping work; weakened by stale evidence surviving a back-edge and a fail-open Stop gate |

**Overall: 41 / 100.** This is the mean of the 12 scores (530 / 12 = 44.2), minus 3 points for the P0 correctness defects that make the gates less trustworthy.

---

*Read-only audit. No skill, agent, script, policy or repository code was changed. Remediation waits for explicit approval.*
