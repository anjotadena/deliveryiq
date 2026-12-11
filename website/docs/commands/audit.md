---
sidebar_position: 18
title: /deliveryiq:audit
description: Audit a repository's existing Claude Code configuration; read-only.
---

# `/deliveryiq:audit`

## Purpose

Shows what DeliveryIQ will reuse in a repository's existing Claude Code configuration, what conflicts at runtime, which capabilities and business domains are covered, and what DeliveryIQ is currently allowed to change. It audits **configuration**; to audit code or a site for defects use [`/deliveryiq:repo-audit`](/commands/repo-audit). It is a command alias of the read-only report of [`/deliveryiq:sync`](/commands/sync): the same steps, with nothing applied.

## Syntax

```text
/deliveryiq:audit [--json]
```

## What happens

1. `claude-config.mjs audit` inventories agents, skills, legacy commands, rules, hooks, permissions, MCP server names and every `CLAUDE.md` (managed, user, project, local, nested), and classifies each project component KEEP, REUSE, ENHANCE, REFACTOR, CONSOLIDATE, DEPRECATE, REMOVE, or BLOCKED with a reason.
2. It reports only conflicts the documented Claude Code runtime makes real: a same-name agent in two scopes (the higher-priority one wins), a command shadowed by a skill, a hook DeliveryIQ also runs (plugin hooks are not de-duplicated against settings), a deny rule that kills an allow, a bypass-permissions default, a second full-delivery orchestrator, the same "run the full suite" mandate in several files, and read-only roles that inherit write tools. Merely similar descriptions are reported as a low-confidence `overlap`, never as a duplicate.
3. The skill opens the files behind high-severity and low-confidence findings and drops any it cannot confirm.
4. `claude-config.mjs resolve` is run per capability so you see which provider will do the work and why; `domain-intel.mjs discover` lists business domains the repository's own names and documents evidence, and whether an existing expert covers each.
5. The effective integration mode and scopes are reported (see [Integration modes](/repositories/integration-modes)).

## Agents used

None.

## Files modified

None. Secrets are never read into the output: settings, hooks and MCP entries are reduced to names and redacted rule strings, and `.env` files are not opened.

## Limits

"Loaded" versus "available" status is derived from the documented Claude Code rules; the live session is not observed. Capability matching and domain discovery are keyword and structure heuristics, so a finding is evidence to confirm, not a verdict.

## Related commands

[`/deliveryiq:sync`](/commands/sync) acts on the findings within what you have authorized; [`/deliveryiq:init`](/commands/init) onboards a repository.
