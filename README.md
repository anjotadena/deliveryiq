<p align="center">
  <img src="website/static/img/deliveryiq.png" width="120" alt="DeliveryIQ">
</p>

<h1 align="center">DeliveryIQ</h1>

<p align="center">
  From business intent to production-ready software.
</p>

<p align="center">
  An adaptive, domain-aware, agentic software delivery framework for Claude Code.
</p>

<p align="center">
  <a href="https://anjotadena.github.io/deliveryiq/"><img alt="Documentation" src="https://img.shields.io/badge/docs-deliveryiq-c15f3c"></a>
  <a href="https://github.com/anjotadena/deliveryiq/actions/workflows/docs.yml"><img alt="Documentation build" src="https://github.com/anjotadena/deliveryiq/actions/workflows/docs.yml/badge.svg"></a>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

DeliveryIQ understands your repository, reuses the Claude Code configuration it already has, resolves the capabilities a task needs instead of assuming agent names, sizes the workflow to the task's risk, implements and verifies the change, and drives delivery toward a pull request — pausing for your approval at the decisions that stay yours to make.

Coming from Asterweave? DeliveryIQ is the same project, renamed and extended: see **[Migrating from Asterweave](https://anjotadena.github.io/deliveryiq/getting-started/migrating-from-asterweave)**. Old repositories keep working until you migrate.

It does not impose Clean Architecture, DDD, CQRS, MVVM, or Redux. It discovers and preserves whatever architecture is already there.

---

## Quick start

```text
/plugin marketplace add anjotadena/deliveryiq
/plugin install deliveryiq@at-digital-labs
/plugin enable deliveryiq@at-digital-labs      → prompts for your GitHub token
/reload-plugins
/deliveryiq:doctor                             → confirms hooks, state, stack, MCP
```

Then, inside a repository:

```text
/deliveryiq:init
```

Reads your code, tests, and CI, then proposes an evidence-backed `CLAUDE.md`, `.claude/rules/`, and `.claude/deliveryiq.json` for your approval — DeliveryIQ's repository-onboarding step.

```text
/deliveryiq:deliver owner/repository#123
```

Analyzes the issue, writes an executable task contract, plans and reviews the plan, implements in increments, verifies with code-bound checks, runs code and security review, and opens a pull request. Routine decisions proceed without asking; it pauses for your approval of high-risk plans (migrations, authentication, financial behavior, infrastructure) and before push/PR unless invoked with `--auto-pr`.

Full walkthrough: **[Getting started →](https://anjotadena.github.io/deliveryiq/getting-started/installation)**

---

## Why DeliveryIQ?

AI can generate code quickly. Autonomous coding becomes unreliable when requirements are ambiguous, agents don't understand the repository, context is lost between sessions, multiple agents duplicate responsibilities, tests aren't used as gates, external writes are assumed to succeed, pipelines fail after PR creation, or review comments pile up unhandled.

> **DeliveryIQ provides capability. The repository provides context. Specifications provide intent. Tests provide proof.**

| | |
| --- | --- |
| **DeliveryIQ** | Reusable agentic workflow — orchestration, generic agents, verification, retries, PR/pipeline handling |
| **Repository `.claude/`** | Repository-specific engineering knowledge — rules, domain agents, routing |
| **`specs/`** (optional) | Business/system intent — requirements, use cases, acceptance criteria |
| **Tests** | Executable proof, not a formality |
| **Workflow state** | Durable progress, so a session can be resumed rather than restarted |

---

## How it works

Delivery runs a deterministic graph, where every failure routes back to implementation rather than forward:

```mermaid
flowchart TD
    A[Intake] --> B[Analyze]
    B --> C[Challenge]
    C --> D[Plan]
    D --> E{Human approval}
    E -->|approved| F[Implement]
    E -->|questions| C
    F --> G[Test]
    G -->|fail| F
    G -->|pass| H[Runtime verify]
    H -->|fail| F
    H -->|pass| I[Code + security review]
    I -->|blocking finding| F
    I -->|pass| J[Submit PR]
    J --> K[Monitor pipeline]
    K -->|fail| F
    K -->|pass| L[Resolve review comments]
    L -->|actionable| F
    L -->|clear| M[Update work item]
    M --> N[Report]
```

It never merges, self-approves, dismisses reviews, bypasses checks, or deletes branches. **[Full architecture →](https://anjotadena.github.io/deliveryiq/architecture/overview)**

---

## Daily workflow

```text
/deliveryiq:deliver 4821
```

DeliveryIQ reads the ticket, loads repository context, plans, implements, tests, reviews, opens the PR, and monitors CI on its own. You review: ambiguous requirements it flags, important architecture decisions in the plan, and the resulting PR. You don't need to invoke every internal agent by hand — the graph decides which checks a change needs.

Run `/deliveryiq:init` when adopting a repository or when its architecture/tooling changes meaningfully — not before every ticket.

**[Daily workflow guide →](https://anjotadena.github.io/deliveryiq/usage/daily-workflow)** · **[Cheat sheet →](https://anjotadena.github.io/deliveryiq/usage/cheat-sheet)**

---

## DeliveryIQ vs. your repository

**DeliveryIQ owns:** reusable orchestration, generic agents, delivery/verification/retry logic, PR and pipeline handling, workflow state.
**Repository `.claude/` owns:** architecture conventions, project rules, technology conventions, domain-specific agents, routing configuration.
**`specs/` owns:** requirements, constraints, use cases, acceptance criteria — read and linked by DeliveryIQ, never generated by it.

```text
┌─────────────────────────────┐
│ DELIVERYIQ                  │
│ Reusable capability         │
│ Skills · Generic agents     │
│ Orchestration · Workflow    │
│ state                       │
└──────────────┬──────────────┘
               │
               ▼
┌─────────────────────────────┐
│ REPOSITORY                  │
│ .claude/ · specs/           │
│ src/ · tests/                │
└─────────────────────────────┘
```

> Do not duplicate DeliveryIQ's workflows or generic agents inside a repository's `.claude/`.

**[DeliveryIQ vs. the repository →](https://anjotadena.github.io/deliveryiq/concepts/plugin-vs-repository)**

---

## Commands

| Command | Purpose |
| --- | --- |
| `/deliveryiq:init` | Align a repository's `.claude/` with evidence-backed context |
| `/deliveryiq:deliver <issue ...>` | Run the full intake → PR graph; several tasks are planned together into the fewest safe pull requests |
| `/deliveryiq:complete-project` | Audit an existing repository and finish its remaining modules with parallel workstreams |
| `/deliveryiq:analyze` / `/deliveryiq:challenge` | Understand and grill a task before planning |
| `/deliveryiq:review` | Independent staff **and** security review of a diff |
| `/deliveryiq:resume` | Resume durable workflow state |
| `/deliveryiq:handoff [create|resume|status]` | Hand a long session's task to a fresh session with an evidence-labeled handoff |
| `/deliveryiq:daily` | Triage assigned work, read-only |
| `/deliveryiq:doctor` | Diagnose plugin/repository health, configuration conflicts and legacy layout |
| `/deliveryiq:sync` | Refresh the incremental repository profile, detect drift, apply only improvements you authorized, migrate from Asterweave; `--report` audits the existing `.claude/` configuration read-only |
| `/deliveryiq:status` | One-screen delivery state (read-only) |
| `deliveryiq` (CLI, preview) | Standalone terminal CLI: GitHub sign-in, repository connect, `doctor`, `config`, `trust` — run from `packages/cli`; no agent loop yet |
| `deliveryiq skill list|show|route` (CLI, preview) | Discover, inspect and route the contribution skills; `run start --workflow auto|contribute|audit` |
| `deliveryiq run show\|approve\|abort` (CLI, preview) | Inspect, approve or abort a persisted workflow run (graphs, guard, approvals, hooks). Phase B is simulated: no model calls and no real tool execution; starting a run is a hidden development command |

**[Complete command reference →](https://anjotadena.github.io/deliveryiq/commands/overview)**

### CLI (preview)

`packages/cli` is a zero-dependency Node 22+ command-line interface that is not published to npm yet. Run it from a clone with `node packages/cli/bin/deliveryiq.mjs doctor`. Its tests (`npm run test:cli`) also need Node 22+ (the repository root still allows Node 18 for the plugin scripts); the runner stops with a clear message on an older Node.
**[CLI documentation →](https://anjotadena.github.io/deliveryiq/cli/overview)**

---

## What's included

- **25 workflow skills** (including `contribute`, `repo-audit`, `issue-triage`, `bug-fix`; see [docs/contribution-skills.md](docs/contribution-skills.md)) under the `/deliveryiq:` namespace. In 0.11.0 `feature-implement`, `test-verify`, `pr-review`, `pr-prepare` and `audit` merged into `implement`, `test`, `review`, `submit-pr --prepare` and `sync --report`.
- **12 specialist agents**, least-privilege by design — read-only analyzers/reviewers, write-capable implementers/testers.
- **GitHub MCP** for issues, PRs, CI checks, and review comments, with an **optional Azure DevOps MCP** for organizations tracking work in Azure Boards instead.
- **Deterministic hooks**: a destructive-command guard that also asks before pushes to `main`/`master` and, under a task contract, before any external action you have not granted; an auto-continue stop gate for active runs; a bounded completion gate that blocks a "done" claim over failing, stale or missing checks; checkpoint/resume hooks for long sessions; a per-workstream ownership guard for parallel completion runs; and an opt-in context-budget handoff reminder.
- **Batch delivery**: several tasks share one plan, one branch, one review, one gate and one pull request where that is safe; each assignment runs in a fresh agent context that ends after its handoff, in one reusable worktree that is removed once its work has landed. See [Delivering several tasks at once](https://anjotadena.github.io/deliveryiq/usage/batch-delivery).
- **Task contract and verification registry**: a persisted contract (outcome, criteria mapped to checks, scope, assumptions, authorized actions), risk-scaled lifecycle paths, code-bound check results that go stale when code changes, and bounded retry/no-progress/drift limits. See [Task contract and verification](https://anjotadena.github.io/deliveryiq/advanced/task-contract-and-verification).
- **Progressive stack rule packs**: .NET/ASP.NET Core/WPF/WinForms, Angular/React/React Native/Node/Next/Nest/Electron, PHP/Laravel, WordPress, Python/Django, Flutter, and mobile concerns.

---

## Example

```text
/deliveryiq:deliver 4821
```

```text
ADO-4821 "Prevent duplicate refunds"
   ↓
FR-4821-01 / UC-4821-01   (proposed and approved, if specs/ exists)
   ↓
Implementation + tests
   ↓
Independent code + security review
   ↓
Pull Request #391
```

DeliveryIQ handles the routine delivery. You remain responsible for ambiguous product decisions, high-risk changes, and final approval under your team's normal governance.

---

## Documentation

**[anjotadena.github.io/deliveryiq →](https://anjotadena.github.io/deliveryiq/)**

Getting started · Using DeliveryIQ day to day · Architecture · Commands · Agents · Rules · Hooks · Repository integration · Specifications · Configuration · Troubleshooting · Contributing.

---

## Requirements

| Requirement | Why |
| --- | --- |
| Claude Code 2.1.218+ | Plugin, skill, and hook APIs used here |
| Node.js 18+ | Deterministic hooks and state scripts |
| Git | Issue-to-PR delivery |
| Fine-grained GitHub token | Scoped to the repos and operations you allow |
| Node.js 20+ (only for Azure DevOps) | Required by the official Azure DevOps MCP server |

The plugin ships **disabled by default** — enabling it activates hooks and requests GitHub configuration. Full details: **[Prerequisites →](https://anjotadena.github.io/deliveryiq/getting-started/prerequisites)**

---

## Contributing

```bash
npm install
npm run check   # validate manifest + run unit tests, offline
```

See **[Contributing →](https://anjotadena.github.io/deliveryiq/contributing/development)** for repository layout, testing, and documentation guidelines.

## License

[MIT](./LICENSE) © AT Digital Labs
