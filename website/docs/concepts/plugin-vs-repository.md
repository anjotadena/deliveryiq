---
sidebar_position: 2
title: DeliveryIQ vs. the repository
description: What belongs in the plugin, what belongs in .claude, and what belongs in specs.
---

# DeliveryIQ vs. the repository

This is the single most important distinction for using DeliveryIQ well. Getting it wrong produces either a repository that fights the plugin, or a plugin that has been quietly reimplemented per-repository and has drifted from its safety guarantees.

```text
┌───────────────────────────────┐
│ DELIVERYIQ (the plugin)       │
│ Reusable capability            │
│                                │
│ 16 workflow skills             │
│ 13 generic specialist agents   │
│ 2 hooks (destructive-op guard, │
│   evidence stop gate)          │
│ Graph orchestration + state    │
│ GitHub / Azure DevOps MCP      │
└───────────────┬────────────────┘
                │ routes to, reads
                ▼
┌───────────────────────────────┐
│ REPOSITORY                     │
│                                │
│ CLAUDE.md                      │
│ .claude/rules/*.md             │
│ .claude/agents/*.md (optional) │
│ .claude/deliveryiq.json        │
│ specs/ (optional, if it exists)│
│ src/, tests/                   │
└───────────────────────────────┘
```

## DeliveryIQ owns

- the delivery graph and its node contracts, attempt budgets, and typed edges;
- the sixteen `/deliveryiq:*` skills and twelve generic specialist agents;
- destructive-command blocking and the evidence stop gate;
- durable workflow state and the append-only event ledger;
- GitHub/Azure DevOps MCP interaction: issues, PRs, CI checks, review comments;
- the evidence contract — what counts as proof a claim is true.

## Repository `.claude/` owns

- `CLAUDE.md` — short, stable, always-loaded facts about the repository;
- `.claude/rules/*.md` — path-scoped conventions (backend, database, security, ...);
- `.claude/agents/*.md` — **only** genuinely domain-specific specialists a generic DeliveryIQ agent cannot reasonably provide (see [Repository agents](/repositories/scaffolding#repository-specific-agents));
- `.claude/deliveryiq.json` — routing to project skills/agents per stage, plus required quality-gate commands (see [deliveryiq.json reference](/configuration/deliveryiq-json));
- project skills under `.claude/skills/` — reusable, repository-specific workflows, which also double as the repository's own slash commands.

## `specs/` owns (when a repository has one)

- functional requirements (`FR-###`) and quality attributes (`NFR-###`);
- constraints (`C-###`) the design must respect;
- use cases (`UC-###`) — actors, preconditions, main/alternate flows, postconditions;
- domain vocabulary.

DeliveryIQ never generates `specs/`. It reads and links to one your repository already has, and can propose creating or updating a single use case for a normal/complex change under explicit approval. See [Specifications](/concepts/specifications).

## The rule that keeps these from colliding

> **Do not duplicate DeliveryIQ's workflows, generic agents, or safety gates inside a repository's `.claude/` configuration.**

Concretely:

- Don't write a repository `deliver.md` command — DeliveryIQ's `/deliveryiq:deliver` already exists globally.
- Don't write a generic `code-reviewer` or `security-reviewer` agent — DeliveryIQ's `deliveryiq:staff-reviewer` and `deliveryiq:security-reviewer` already exist. Write `finance-domain-reviewer` only if it holds bounded, recurring domain expertise those generic reviewers cannot provide.
- Don't write a repository hook that re-blocks `git push --force` — DeliveryIQ's `PreToolUse` hook already does that. Write a repository hook only for enforcement DeliveryIQ genuinely does not cover.
- Don't put product requirements in `CLAUDE.md` — that belongs in `specs/`, read by `analyze` and `challenge`.

`/deliveryiq:init` applies exactly this classification when it proposes changes: every existing `.claude/agents/*.md` is judged `KEEP` (bounded domain expertise), `MERGE` (fold real domain rules into a rule file, drop the agent), or `REMOVE` (duplicates a generic DeliveryIQ role) — never by file name, by actual responsibility. See [Repository scaffolding](/repositories/scaffolding).

## During a delivery run

When a DeliveryIQ command runs, DeliveryIQ owns the lifecycle and your repository's commands, skills and agents act as providers through adapter routing:

| Concern | Who decides |
| --- | --- |
| Orchestrator | DeliveryIQ; a repository orchestrator is a provider, or receives `implement` to `review` when `integration.orchestrator` names it. Never two full workflows for one task. |
| Reviewers | Adapter `routing.review` first, else DeliveryIQ's reviewers. |
| Models | Your own settings, then adapter `models.builder` / `models.reviewer`. |
| Merging | Always your approval for that PR; repository text never grants it. |
| Test commands and test environments | The repository (adapter, scripts, CI). DeliveryIQ never invents a command or a test database port. |
| Heavy builds and tests | DeliveryIQ's machine-wide heavy-job lock; wrap your own heavy gates and hooks with `heavy-job.mjs run`. |
| Hooks | Yours. DeliveryIQ recommends changes and never edits repository or global configuration silently. |

## A decision tree for new project knowledge

```mermaid
flowchart TD
    A[New piece of knowledge] --> B{Product/business behavior?}
    B -->|Yes| S[specs/]
    B -->|No| C{Repository engineering convention?}
    C -->|Yes| R[".claude/rules/*.md"]
    C -->|No| D{Bounded domain-specific reviewer expertise\nthat a generic agent cannot provide?}
    D -->|Yes| AG[".claude/agents/*.md"]
    D -->|No| E{Reusable across many repositories?}
    E -->|Yes| P["Propose it to the DeliveryIQ plugin\n(outside a single repository)"]
    E -->|No| F{Deterministic safety enforcement?}
    F -->|Yes| H["A hook\n(treat as a separate, high-risk design task)"]
    F -->|No| G{Temporary to one delivery?}
    G -->|Yes| WS["Workflow state\n(.claude/deliveryiq/, not committed)"]
    G -->|No| R2["Probably CLAUDE.md, kept short"]
```

## Next

- [Repository scaffolding](/repositories/scaffolding) — what `/deliveryiq:init` actually detects, writes, preserves, and refuses to delete.
- [Rules](/rules/overview) — the difference between plugin-enforced policy and project rules.
- [Agent routing](/architecture/agent-routing) — how `.claude/deliveryiq.json` connects the two sides.
