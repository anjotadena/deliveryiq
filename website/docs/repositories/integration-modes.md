---
sidebar_position: 4
title: Integration modes
description: How DeliveryIQ adapts to an existing .claude configuration, who owns what, and who may authorize changes.
---

# Integration modes

DeliveryIQ adapts to the repository; the repository does not adapt to DeliveryIQ. It never assumes it is the only framework installed and never assumes local configuration replaces global configuration. It reads the real precedence rules:

- **Settings** merge by scope (managed, command line, local, project, user); list keys such as `permissions.allow` combine, `hooks` merge across levels, and a `deny` at any level cannot be overridden by another.
- **Memory** (`CLAUDE.md`, `CLAUDE.local.md`, ancestors, `.claude/rules/*.md` without `paths:`) is concatenated at launch; nested and `paths:`-scoped files load on demand.
- **Agents** with the same name resolve managed, `--agents`, project, user, then plugin; plugin agents are also reachable by their namespaced name.
- **Skills** resolve enterprise, personal, project; plugin skills are namespaced and never collide.

## Ownership

| DeliveryIQ owns | The repository owns |
| --- | --- |
| Orchestration, discovery method, capability resolution, risk assessment, collaboration limits, validation coordination | Requirements, architecture decisions, coding standards, build and test commands, security constraints, domain experts, deployment constraints |

A file DeliveryIQ generated is recorded with its hash in `.claude/deliveryiq-scaffold.json`. Edit it and it becomes user-owned: sync reports the drift and never overwrites it.

## Modes

| Mode | May do |
| --- | --- |
| `integrate` (default) | Read, reuse, report conflicts. Writes nothing to the repository's configuration. |
| `enhance` | Create files (for example a justified domain expert) and update unedited DeliveryIQ-generated artifacts. |
| `optimize` | Also change user-owned configuration and remove it. |

## Who may authorize

A committed file cannot grant authority, because a cloned repository is untrusted. So two things must agree:

1. The repository may declare a **ceiling**: `"integration": { "mode": "enhance" }` in `.claude/deliveryiq.json`. It can only lower what is allowed.
2. **You** grant scopes locally with `/deliveryiq:sync --grant enhance create,managed`. The grant is stored in `.claude/deliveryiq/authorization.json`, which is honored only while Git ignores it, it is untracked, and it names this repository's path.

The effective mode is the lower of the two. Scopes: `create`, `managed`, `user-owned`, `remove`. Once granted, safe changes in scope need no repeated approval. Optimize mode is not a bypass: permission policy, credentials, personal and managed settings, `.mcp.json` and `CLAUDE.local.md` are never modified in any mode.

## Capabilities, not agent names

The orchestrator asks for a capability (`implementation`, `security-review`, `business-validation`...). `claude-config.mjs resolve` picks, in order: a provider you configured under `capabilities` (or `routing`), an existing project or user agent or skill, a DeliveryIQ agent, a temporary consultation, and only for recurring need a persistent specialist. A provider qualifies by what its description says, never by file name, and must have the tools to do the work.

## One coordinator

If the repository has its own full-delivery orchestrator, DeliveryIQ reports `multiple-orchestrators` and stays the single coordinator, using project agents as stage providers. Set `"integration": { "orchestrator": "project:<agent>" }` to delegate the implement-to-review stages to it as one bounded assignment; DeliveryIQ keeps the task contract, verification gate, CI and PR.

## Domain experts

Domains come from the repository's own evidence (module and file names, document headings), never from a built-in industry list. Each is recommended `reuse` (an existing expert covers it), `consult` (strong evidence, no expert: a temporary read-only consultation), or `provision` (needed in at least `domains.provisionAfter` tasks, default 3, with no expert). Experts are read-only by default, recommend rather than approve, and keep their knowledge in your documents, not in the agent file. See [adapter fields](/configuration/deliveryiq-json).
