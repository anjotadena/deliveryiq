---
sidebar_position: 1
title: Agent overview
description: The twelve specialist agents, their tool permissions, and the executor/evaluator split.
---

# Agent overview

DeliveryIQ ships **twelve specialist agents** — Markdown files under `plugins/deliveryiq/agents/` with a frontmatter tool allowlist and a scoped system prompt. The session running `/deliveryiq:deliver` is the coordinator; it delegates a node to an agent only when the [delivery profile](/concepts/delivery-profiles) and the node's condition call for one (a Fast task uses 0–1 agents, Standard 2–3, Critical 4–6), either a plugin agent or a project-specific agent configured through [agent routing](/architecture/agent-routing). Adapter `models.builder` and `models.reviewer` set the model for spawned implementers and reviewers.

## Executor / evaluator separation

Read-only analyzers and reviewers cannot edit files; only implementers and testers can write, and only within their assigned scope. This separation means the agent that reviews a change is never the agent that wrote it.

| Agent | Read | Write | Role |
| --- | :---: | :---: | --- |
| [`repo-analyzer`](/agents/repo-analyzer) | ✅ | — | Repository discovery |
| [`requirements-challenger`](/agents/requirements-challenger) | ✅ | — | Requirements challenge |
| [`architect`](/agents/architect) | ✅ | — | Implementation planning |
| [`implementer`](/agents/implementer) | ✅ | ✅ | Bounded implementation |
| [`test-engineer`](/agents/test-engineer) | ✅ | ✅ (tests only) | Writing missing tests |
| [`verification-engineer`](/agents/verification-engineer) | ✅ | — | Runtime acceptance verification (`runtime` criteria only) |
| [`staff-reviewer`](/agents/staff-reviewer) | ✅ | — | Staff-level code review |
| [`security-reviewer`](/agents/security-reviewer) | ✅ | — | Independent security review |
| [`pr-engineer`](/agents/pr-engineer) | ✅ | — (Git/MCP only) | PR, pipeline, and work-item operations when a separate context is needed |
| [`failure-analyst`](/agents/failure-analyst) | ✅ | — | Diagnosing a repeated failure signature |
| [`scaffold-architect`](/agents/scaffold-architect) | ✅ | — | Repository scaffold design |
| [`scaffold-auditor`](/agents/scaffold-auditor) | ✅ | — | Independent scaffold audit |

## Reviewer → implementer loop

```mermaid
flowchart LR
    R["Reviewer\n(staff-reviewer / security-reviewer)"] -->|blocking finding| O["Coordinator (deliver session)"]
    O -->|bounded assignment| I[Implementer]
    I -->|change| V[Verification / tests]
    V --> R
```

A finding never gets fixed by the agent that raised it. Only blocking findings route back through the coordinator to `implementer` as a bounded correction; the affected checks are re-verified, and a re-review follows only when the fix touches a high-risk path or sensitive symbol.

## Repository-specific agents

A repository can define its own agents under `.claude/agents/*.md` and route a graph stage to one through `.claude/deliveryiq.json`. Create one only for genuinely bounded, recurring **domain** expertise a generic DeliveryIQ agent cannot reasonably provide — for example `finance-domain-reviewer` for regulated settlement logic. Do not create one for generic code review, generic security review, or generic implementation; DeliveryIQ already provides those. See [Repository-specific agents](/repositories/scaffolding#repository-specific-agents) and [DeliveryIQ vs. the repository](/concepts/plugin-vs-repository).

## Related

[Agent routing](/architecture/agent-routing) — how a graph stage resolves to a plugin or project agent.
