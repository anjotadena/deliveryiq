# DeliveryIQ software-factory review and parent delivery mode

- Date: 2026-12-23. Subject: `plugins/deliveryiq` 0.10.0 at `main` 22f632b, changes on branch `feat/parent-delivery-mode`.
- Inputs:
  - the repository;
  - the earlier [delivery performance audit](delivery-performance-audit.md) (2026-12-12) and its remediation in PRs #23–#25;
  - the book *Advanced Claude Code – Professional Edition* (Rayón, Packt), read from the local PDF;
  - the representative parent issue `Kairos-Business-Solutions-PH/kairos-erp#257`, read through `gh api graphql` (read-only).
- Labels for numbers: **M** measured here, **D** derived from measured numbers, **E** estimate, **U** unverified or not measurable here.

## 1. Summary

DeliveryIQ already implements most of the requested software-factory model, so this was not a rebuild. Already in place:

- risk-sized paths: Fast, Standard and Critical profiles;
- one coordinator session with conditional specialist agents;
- an adaptive batch planner with one fresh context per assignment, one worktree per batch and parallel worktrees only for disjoint paths;
- freshness-aware verification;
- bounded loops: a stable failure signature that repeats blocks the step;
- checkpoints and resume, safe worktree cleanup, and deterministic metrics.

The December audit's defects were remediated in PR #23. That remediation is taken from the commit and its tests, not measured again.

The one mandatory capability that was missing is **parent issue delivery**: one parent issue and its nested sub-issues delivered as **exactly one pull request**, with traceability and safe resumption. It is now a mode of the existing planner, not a new skill, agent, hook or engine. The change adds:

- one pure library (`lib/issue-tree.mjs`, ~230 lines) that reads GitHub and Azure DevOps hierarchies;
- about 120 lines in `batch-state.mjs` and `lib/batch-plan.mjs`;
- 13 tests;
- documentation.

A second, small harness fix stops the test runner inheriting the user's `DELIVERYIQ_*` settings. Before the fix, that leak caused 14 false failures in a session with `DELIVERYIQ_DISABLE_DESTRUCTIVE_GUARD` set (M).

Nothing was removed. No supported command, mode or state file changed meaning.

## 2. Existing architecture, as traced from code

```
/deliveryiq:deliver ─► scaffold verify, profile refresh ─► graph-state init (or resume)
  ├─ scope:    single (current checkout) | batch (batch-state plan) | parent (new)
  ├─ intake    task-contract init; risk from the change, profile Fast/Standard/Critical
  ├─ analyze   reuse a fresh context manifest; analyzer agent only for Critical without one
  ├─ challenge skipped (Fast) | inline (Standard) | challenger + domain experts (Critical)
  ├─ plan/approve  inline | architect + independent plan review; human only where tier/irreversibility needs it
  ├─ implement inline | implementer | batch loop: next → claim → agent → finish → integrate
  ├─ test      verification-registry affected / run --required (fresh evidence reused)
  ├─ verify    skipped without runtime criteria
  ├─ review    one consolidated review (+ security when the diff needs it); bounded back-edges
  ├─ submit-pr final gate on final head; deterministic git/gh; batch pr-body
  ├─ monitor-pipeline  skipped without CI; bounded poll
  └─ resolve comments, update work item, cleanup
Hooks: PreToolUse guard (destructive, push, forged records), PostToolUse task state, Stop gates (bounded).
```

| Stage | Trigger | Delegated to | Repeats | Bound |
| --- | --- | --- | --- | --- |
| challenge | Standard with ambiguity, Critical | requirements-challenger, domain experts | at most one resolution round | `graph-state` attempts |
| implement | every run | implementer or inline; one fresh agent per batch assignment | back-edges from test, review, CI | implement at most 3 entries; same signature twice blocks |
| review | every run | staff-reviewer, security-reviewer when triggered | re-review only when a fix needs it | review at most 2 |
| batch task | per assignment | implementer | retry with a changed reason | `maxTaskAttempts` 3, `maxTaskRetries` 2 |

Sources: [skills/deliver/SKILL.md](../../plugins/deliveryiq/skills/deliver/SKILL.md), [references/graph-contract.md](../../plugins/deliveryiq/references/graph-contract.md), [references/batch-delivery.md](../../plugins/deliveryiq/references/batch-delivery.md), `scripts/graph-state.mjs`, `scripts/batch-state.mjs`.

## 3. Book recommendations against this repository

| Book recommendation | Where | Status in DeliveryIQ | Decision |
| --- | --- | --- | --- |
| Four layers: spec, harness, loop, graph (one question each) | Ch. 17 | Spec is the task contract; harness is the adapter, hooks and scaffold; loop is the verification registry, gates and attempt limits; graph is `graph-state`, `batch-state` | Retain. Map, don't add engines |
| Per-task spec: what is asked, allowed files, success command | p. 285 | Contract `criteria`→checks, `likelyFiles`, plan `paths`; `finish` refuses unmet criteria | Retain |
| "Not every process needs a graph" | p. 288 | Fast profile: no plan, worktree or agents; a single task skips the batch layer | Retain |
| Handful rule; don't delegate verification inside a session | pp. 3, 193 | Inline execution for small units (`execution: inline`); delegate only where a step says | Retain |
| Independent read-only verifier at the gate, different context | p. 283, 293 | staff and security reviewers read-only, given ranges not builder conclusions | Retain. Different-model verifier is a configuration choice (`models.reviewer`), not forced |
| Rule of two corrections | p. 271 | Same failure signature twice blocks; `failure-analyst` once on repetition | Retain (already the policy) |
| Diagnose by layer: harness, loop, spec, graph | Table 17.6 | `failure-analyst` attributes each repeated failure to one layer in that order; `retro` names the layer of every improvement | Implemented (existing text replaced, not appended) |
| Turn repeated corrections into checks | p. 283 | `retro`, domain-expert recurrence rule; this change's test-env isolation is an example | Retain |
| State on disk; each field one writer | pp. 281, 287 | All state through scripts under locks; parent stages are *derived*, not stored | Retain |
| Side-effecting nodes safe to run twice | p. 288 | `delivered` now refuses a second PR number; `landed` is idempotent; branch reuse | Implemented for PR creation |
| 3–5 worktrees | p. 14 | `maxParallel` 2 by default, resource-gated | Retain the default. Raising it to 3 is unmeasured and left to configuration |
| `/batch`: one PR per unit | p. 16 | Opposite of parent mode | Not adopted for parent work. `--mode single` covers it |
| Parent/child issues, integration branch, single PR | not covered | — | DeliveryIQ's own design (section 5) |
| CLAUDE.md under ~200 lines, progressive disclosure | Ch. 6 | Repo CLAUDE.md 33 lines; deliver skill loads references on demand | Retain |
| Hard limits on unattended runs (`--max-turns`, budget) | p. 282 | Plugin runs in the user's session; batch budgets are instructions plus measurement | Unchanged. Already stated in "What is not enforced" |

## 4. Simplification matrix

Classification of the significant components after reading their code and tests. "Evidence" is what decides the class.

| Component | Class | Evidence and reason |
| --- | --- | --- |
| `deliver` skill (coordinator) | RETAIN, extended | Single coordinator; profiles size the run; now also selects parent scope |
| Fast/Standard/Critical profiles | RETAIN | Already the requested fast/standard/complex paths; names kept for compatibility |
| `batch-state` + `batch-plan` | RETAIN, extended | Already does grouping, scheduling, integration, PR body, landing; parent mode reuses all of it |
| Parent mode as a new skill or engine | REJECTED | Would duplicate the batch control plane |
| `graph-state` | RETAIN | Bounded back-edges, attempt limits, stable-failure blocking, tested |
| `task-contract`, `verification-registry` | RETAIN | Objective completion evidence; freshness-aware since #23 |
| Hooks (guard, task state, stop gates) | RETAIN | Bounded; fail-closed fixes landed in #23 |
| 12 agents | RETAIN | Each conditional on profile or trigger (deliver skill "Profiles"); none mandatory for Fast |
| `implement` vs `feature-implement`; `test` vs `test-verify`; `review` vs `pr-review`; `audit` vs `repo-audit`; `submit-pr` vs `pr-prepare` | CONSOLIDATE (done, owner-approved) | Four were already thin aliases. Merged into `implement`, `test`, `review`, `submit-pr --prepare`; `audit` was `sync`'s read-only report and is now `sync --report` (`repo-audit` audits code, a different job, and stays). Skills 30 → 25; model-invocable 17 → 14; session-start descriptions 3,453 → 3,030 bytes (M). Old names are CLI aliases; the `contribute@1` node ids are unchanged |
| `complete-project` | DEFER review | Overlaps batch delivery for whole-module work; separate completion-state engine (812 lines). Not touched here |
| `handoff` + `task-checkpoint` + `resume` | RETAIN | Different lifetimes: cross-session file, in-run snapshot, graph resume |
| Test runner env inheritance | SIMPLIFY (fixed) | 14 false failures from user env (M) |

## 5. Architecture decisions

1. **Parent is a planner mode.** `--mode parent` gives one batch with all tasks. Branch, worktrees, assignments, integration, review plan, gate, PR body and landing are the existing batch code. No new agent, skill, hook or state file.
2. **Keep `--mode batch` as it is.** In DeliveryIQ, `batch` already means "one PR wherever possible". The prompt's "batch mode" (unrelated issues delivered independently) is the default `adaptive`, or `single` for strictly one PR each. Renaming would break existing invocations and configuration.
3. **Fetch with the model, normalize offline.** Plugin scripts have no network access by rule. One GraphQL call fetches the tree, and `batch-state.mjs tree` normalizes it deterministically:
   - completed, duplicate, not-planned, blocked and informational issues;
   - cycles and duplicate references;
   - checklist items as candidate criteria;
   - in-tree dependencies;
   - truncated pages and depth limits as warnings.
4. **Never split a parent silently.** What would split in `adaptive` mode (urgent, isolated, hard rollback, several deploy targets, mixed risk) becomes `concerns` in the plan and the PR. Two cases are escalated to the user instead of cut: a parent above the review budget, and a parent above the 50-criteria contract capacity.
5. **Decisions stay with people.** Checklist items worded as decisions are listed in `needs` for the user. Issue #257's open child #347 has one ("Decide whether writes are limited to the creator…").
6. **Stages are derived, not stored.** `pending → ready → implementing → verified → integrated → delivered` comes from task, unit and batch status, so every stored field keeps one writer. "Delivered" means the PR merged (`landed`), not that it was opened.
7. **One PR, idempotently.** `delivered` refuses a different PR number for a batch that has one (`--replace` only after a closed-unmerged PR). `next` tells a resumed run to update the recorded PR. The doc requires `gh pr list --head <branch> --state all` before creating one.
8. **Closing references.** The PR body has:
   - `Closes` for each completed child;
   - `Closes` for the parent only when nothing of it remains open, otherwise `Part of`;
   - `Refs` for unfinished children.

   For Azure DevOps items the keyword is `Fixes AB#<id>`, because Azure Boards links those. `landed` returns `closeIssues` with an instruction to read each one back and report the still-open ones to the user. Closing keywords work only on default-branch merges, and the existing GitHub and Azure DevOps rules forbid DeliveryIQ to close or resolve work items itself.
9. **Branch names.** `feature/issue-<n>` is the default, `--branch` overrides it, and an existing branch is reused. Parallel task branches are `task/<n>-<child>`. No new adapter key: repositories with other conventions pass `--branch`.
10. **One skill per job.** Each merged pair keeps the documented core command and moves the other's metadata, triggers and unique rules into it. `submit-pr` stays user-invoked only (`disable-model-invocation`), so `--prepare` cannot let the model reach a push on its own in the autonomous permission mode; the cost is that "write the PR description" no longer auto-selects a skill. `implement` becomes model-invocable because building a feature has no remote side effect. In the CLI router, merged names still match bare and resolve to the survivor; core names are explicit only as `/name` or `deliveryiq:name`, so "Implement the fix for the crash" still routes by content to `bug-fix`.

## 6. Implemented changes

| File | Change |
| --- | --- |
| `plugins/deliveryiq/scripts/lib/issue-tree.mjs` (new) | `normalizeTree`, `parentPlan`, `checklist`. It reads GitHub GraphQL, generic trees and Azure DevOps WIQL plus `get_batch`. Provider errors become a blocker (`DELIVERYIQ_TREE_ACCESS`). Bounded (depth 6, 200 issues), pure, untrusted text treated as data |
| `plugins/deliveryiq/agents/failure-analyst.md`, `skills/retro/SKILL.md` | harness → loop → spec → graph attribution, fix only the responsible layer |
| `plugins/deliveryiq/scripts/lib/batch-plan.mjs` | `parent` mode; `parentConcerns`; no split in parent mode; task `source`, `closes`, `partOf` |
| `plugins/deliveryiq/scripts/batch-state.mjs` | `tree` command; `plan --mode parent [--branch]`; parent record and capacity check; parent branch and task-branch names; `closingRefs`, PR "Issues" and "Scope concerns" sections; duplicate-PR refusal (`--replace`); `landed` → `closeIssues`; `stageOf`, `planStatus`, `stages` in `status` |
| `plugins/deliveryiq/scripts/run-tests.mjs`, `packages/cli/scripts/run-tests.mjs` | strip `DELIVERYIQ_*`/`ASTERWEAVE_*` from the test environment |
| `plugins/deliveryiq/skills/deliver/SKILL.md` | scope selection: parent, batch or single; `--mode parent` |
| `plugins/deliveryiq/references/batch-delivery.md` | "Parent delivery" section, mode table |
| `website/docs/commands/deliver.md`, `usage/batch-delivery.md`, `usage/cheat-sheet.md` | usage |
| `plugins/deliveryiq/tests/issue-tree.test.mjs` (new), `batch-plan.test.mjs`, `batch-state.test.mjs` | 13 new tests |
| `docs/audits/bench/parent-mode-bench.mjs` (new) | deterministic planner benchmark |
| `skills/implement`, `test`, `review`, `submit-pr`, `sync` | absorbed `feature-implement`, `test-verify`, `pr-review`, `pr-prepare` (as `--prepare`) and `audit` (as `--report`); those five skill folders and their docs pages removed |
| `packages/cli/src/runtime/skills.mjs` | routes to the surviving skills; `MERGED_SKILLS` maps old names; prefixed core names are explicit |
| `tests/skill-metadata.test.mjs`, `packages/cli/tests/contribution-skills.test.mjs` | merged names are gone as commands and resolve as aliases; `submit-pr` stays user-invoked; routing of old and new names |

## 7. Validation

The commands below were run on this branch (M).

| Command | Result |
| --- | --- |
| `npm run validate` | 0 errors |
| `npm test` | 367 pass, 0 fail (354 on `main`, of which 14 failed in this session's environment before the runner fix) |
| `npm run test:cli` | 1,641 pass (4 failed in this session before the same runner fix) |
| `node website/scripts/check-docs.mjs` | OK |
| `batch-state.mjs tree` on the live #257 hierarchy | 8 issues; 6 children completed before this delivery; 1 pending task (#347) with 11 candidate criteria; 1 decision flagged; 0 warnings |

Required scenarios and their coverage:

| Scenario | Covered by | Status |
| --- | --- | --- |
| Small standalone bug | `remediation`/`task-contract` tests: "a simple README correction is low risk: no plan, no reviewers, no test suites" | existing |
| Normal feature | profile tests ("vocabulary alone is medium") | existing |
| Critical financial logic | "payroll rule change pulls in requirements, domain validation and independent review"; "autonomous mode gates a critical plan with an independent review" | existing |
| Parent, independent children | "parent mode: one integration branch, task branches, …" (ran in parallel worktrees) | new |
| Parent, dependent children | same test (#260 depends on #258) and planner test | new |
| Nested sub-issues | "a GraphQL response with nested sub-issues becomes one plan" | new |
| Multiple unrelated issues | adaptive grouping tests | existing |
| Shared-file conflict | "an integration conflict is reported, changes nothing, and can be resolved"; overlap serialization in the planner | existing |
| Failed task verification | "a failed task … retries with a fresh brief" | existing |
| Repeated failure | "stable repeated failure blocks the workflow"; "the repair loop stops when the same failure repeats" | existing |
| Interrupted session | "an interrupted agent: … completed tasks are not redone" | existing |
| Existing parent PR | "parent mode: …" (`delivered` with another number refused; same PR accepted) | new |
| CI failure | "a failed pipeline check routes back to implement and invalidates the PR" | existing |
| Missing repository access | "a provider error or an unreadable repository is a blocker, never an empty or guessed tree" | new |
| Ambiguous business requirement | Decision items in `needs` (new test); `needs-human` in the graph | new + existing |
| Unavailable native capability | "an unavailable connector never fails the handoff"; "a missing [provider] is reported then ignored" | existing |
| Worktree cleanup preserves user changes | "audit classifies … dirty and orphaned worktrees … and changes nothing"; cleanup tests | existing |
| Invalid external instructions | "a handoff that arrived through a commit is untrusted"; "a repository's own config cannot grant authority"; invalid `source` text dropped (new) | existing + new |
| Existing project configuration | legacy layout and migration tests | existing |

## 8. Benchmark

The command is `node docs/audits/bench/parent-mode-bench.mjs [--tree <fetched tree.json>]`. It runs the real planner with no model, network or Git, using the same classifier for every mode. All numbers below are M.

| Scenario | `adaptive` PRs / reviews / CI | `batch` | `parent` | Concerns surfaced (parent) |
| --- | --- | --- | --- | --- |
| 4 independent children | 1 / 1 / 1 | 1 / 1 / 1 | 1 / 1 / 1 | 0 |
| Chain of 3 + 1 independent | 1 / 1 / 1 | 1 / 1 / 1 | 1 / 1 / 1 | 0 |
| Ledger (hard rollback) + UI (web) + docs (api) | 3 / 3 / 3 | 2 / 2 / 2 | 1 / 1 / 1 | 3 |
| Two children share `src/shared` | 1 / 1 / 1 | 1 / 1 / 1 | 1 / 1 / 1 | 0 (overlap serialized) |

What this shows:

- **For compatible children, the existing planner already made one PR.** Parent mode changes the result only where adaptive would split. In the mixed-risk case it removes 2 of 3 PRs, consolidated reviews and CI runs (D). It also removes the risk of a split nobody chose, by surfacing the concerns instead.
- **For #257, parent intake skips the six already-closed children.** Nothing is re-analyzed or re-delivered for them, so one task is planned instead of seven (D).
- **Context cost.**
  - Parent mode left session-start skill descriptions unchanged at 3,453 bytes (M). The skill consolidation then cut them to 3,030 bytes (−12%, M), over 14 model-invocable skills instead of 17.
  - `deliver/SKILL.md` grew 10,077 → 10,500 bytes (+4%, M) and loads only on invocation.
  - `batch-delivery.md` grew 12,658 → 18,558 bytes (M). It loads only for batch or parent deliveries, and the parent section is the bulk of the growth.

Not measured, so marked **U**: wall-clock delivery duration, tokens per delivery, agent invocations in live runs, review correction cycles and CI waiting time. These need comparable live deliveries on the same repository: a before/after pair of real parent deliveries with `delivery-metrics.mjs report`. That needs the owner's approval to run and was not done. The prompt's targets (30–50% duration, 25–40% tokens, and so on) are therefore **unverified**.

## 9. Compatibility and migration

- Parent mode is not a breaking change: `adaptive`, `batch`, `single` and `hotfix` are unchanged.
- **Breaking for typed commands:** `/deliveryiq:feature-implement`, `/deliveryiq:test-verify`, `/deliveryiq:pr-review`, `/deliveryiq:pr-prepare` and `/deliveryiq:audit` no longer exist in Claude Code (it has no alias mechanism for skills). Use `/deliveryiq:implement`, `/deliveryiq:test`, `/deliveryiq:review`, `/deliveryiq:submit-pr --prepare` and `/deliveryiq:sync --report`. The CLI (`deliveryiq skill show|route`) still resolves the old names, and recorded `contribute@1` runs resume unchanged. Adapter routes name the repository's own skills, not DeliveryIQ's, so no adapter change is needed; a personal or project instruction that tells Claude to type an old command needs updating by hand.
- Plans without `parent` behave exactly as before. New task fields are optional, and `stages` is an added field in `status`.
- `parent` cannot be set as the configured default (`batch.mode`), for the same reason as `hotfix`: it describes one delivery's input.
- `delivered` now refuses a second, different PR number for the same batch. Before, it silently overwrote the record. If a PR was closed unmerged, use `--replace`.
- `npm test` no longer reads `DELIVERYIQ_*` or `ASTERWEAVE_*`. To test with a particular mode, set it inside the test, as the existing tests do.

## 10. Security

- Issue text stays untrusted. The normalizer extracts structure only:
  - numbers, states and labels;
  - checklist lines;
  - "depends on / blocked by #n" references.
- `source` must match an issue-reference pattern, and anything else is dropped (tested).
- Decisions found in issue text go to the user and are never settled by the agent.
- DeliveryIQ never closes an issue: it lists only completed tasks for closing, reads them back after the merge, and reports any still open. Pushing, the PR and merging keep their existing permission-mode rules. Nothing here merges.
- Remaining risks:
  - Label names used for classification are conventions, so a repository with other names gets `pending` (conservative).
  - After a merge outside the default branch, issues stay open until the user closes them; DeliveryIQ reports which.

## 11. Outstanding items and recommendations (not implemented)

1. Run one comparable live parent delivery before and after, with `delivery-metrics.mjs report`, to replace the **U** rows in section 8.
2. Dependencies between Azure DevOps items are read from description text only; `Dependency` links are not part of the recursive hierarchy query. Add them if teams record dependencies that way.
3. A default of 3 parallel workers (`batch.maxParallel`) is unmeasured on the ERP machine. Memory kills were the earlier audit's F3, so keep 2 until measured.

## 12. Usage

```text
/deliveryiq:deliver owner/repo#257                 # an issue with sub-issues selects parent scope
/deliveryiq:deliver owner/repo#257 --mode parent   # explicit
/deliveryiq:deliver #140 #142 #147                 # unrelated issues: adaptive grouping (few, safe PRs)
/deliveryiq:deliver #140 #142 --mode single        # one PR per issue
/deliveryiq:status                                 # stages per sub-issue
/deliveryiq:resume                                 # continue; reuses the branch and the recorded PR
```

Deterministic steps the coordinator runs (also usable by hand):

```text
gh api graphql ... | node plugins/deliveryiq/scripts/batch-state.mjs tree --file -
node plugins/deliveryiq/scripts/batch-state.mjs plan --file plan.json --mode parent [--branch feature/issue-257]
node plugins/deliveryiq/scripts/batch-state.mjs pr-body B1
node plugins/deliveryiq/scripts/batch-state.mjs delivered B1 --pr <url>
node plugins/deliveryiq/scripts/batch-state.mjs landed B1      # → closeIssues to reconcile
```
