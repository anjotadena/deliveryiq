---
sidebar_position: 19
title: /deliveryiq:sync
description: Refresh the repository profile, detect drift, and apply only authorized improvements.
---

# `/deliveryiq:sync`

## Purpose

Keeps DeliveryIQ aligned with a repository as it changes, without overwriting local customization. It is idempotent: with nothing changed it reports nothing to do.

## Syntax

```text
/deliveryiq:sync [--report [--json]] [--grant <enhance|optimize> <scopes>] [--migrate] [--force-refresh]
```

## Options

| Flag | Effect |
| --- | --- |
| `--report` | Read-only: the configuration audit below, with nothing applied. `--json` passes through to `claude-config.mjs audit`. Formerly `/deliveryiq:audit`. |
| `--grant <mode> <scopes>` | Records **your** authorization locally (see [Integration modes](/repositories/integration-modes)). Scopes: `create`, `managed`, `user-owned`, `remove`. |
| `--migrate` | Applies the [Asterweave migration](/getting-started/migrating-from-asterweave) when a legacy layout is present; without it the plan is only shown. |
| `--force-refresh` | Recompute every profile section instead of only stale ones. |

## What happens

1. `repo-profile.mjs refresh` recomputes only profile sections (stack and commands, configuration audit, domains) whose input fingerprints changed.
2. `scaffold-repo.mjs verify` and `claude-config.mjs audit` detect managed-artifact drift, broken routes and conflicts. A generated file you edited becomes user-owned and is never overwritten.
3. In the default `integrate` mode it stops and reports. In `enhance` or `optimize` it applies, one by one, only changes `claude-config.mjs authorize` allows, as the smallest edit that works, and shows the Git diff. Rollback is `git restore`.
4. Permission policy, credentials, personal and managed settings, `.mcp.json` and `CLAUDE.local.md` are never modified in any mode.

## Read-only report (`--report`)

Shows what DeliveryIQ will reuse in a repository's existing Claude Code configuration, what conflicts at runtime, which capabilities and business domains are covered, and what DeliveryIQ is currently allowed to change. It audits **configuration**; to audit code or a site for defects use [`/deliveryiq:repo-audit`](/commands/repo-audit). `/deliveryiq:audit` was merged into this option in 0.11.0; the DeliveryIQ CLI's `skill` command still resolves `audit` to `sync`.

1. `claude-config.mjs audit` inventories agents, skills, legacy commands, rules, hooks, permissions, MCP server names and every `CLAUDE.md` (managed, user, project, local, nested), and classifies each project component KEEP, REUSE, ENHANCE, REFACTOR, CONSOLIDATE, DEPRECATE, REMOVE, or BLOCKED with a reason.
2. It reports only conflicts the documented Claude Code runtime makes real: a same-name agent in two scopes (the higher-priority one wins), a command shadowed by a skill, a hook DeliveryIQ also runs (plugin hooks are not de-duplicated against settings), a deny rule that kills an allow, a bypass-permissions default, a second full-delivery orchestrator, the same "run the full suite" mandate in several files, and read-only roles that inherit write tools. Merely similar descriptions are reported as a low-confidence `overlap`, never as a duplicate.
3. The files behind high-severity and low-confidence findings are opened, and any finding that cannot be confirmed is dropped.
4. `claude-config.mjs resolve` runs per capability so you see which provider will do the work and why; `domain-intel.mjs assess` reports business-domain coverage.
5. The effective integration mode and scopes are reported (see [Integration modes](/repositories/integration-modes)).

Secrets are never read into the output: settings, hooks and MCP entries are reduced to names and redacted rule strings, and `.env` files are not opened. "Loaded" versus "available" status is derived from the documented Claude Code rules; the live session is not observed. Capability matching and domain discovery are heuristics, so a finding is evidence to confirm, not a verdict.

## Files modified

Only within granted scopes, plus the gitignored `.claude/deliveryiq/profile.json` cache.

## Related commands

[`/deliveryiq:doctor`](/commands/doctor), [`/deliveryiq:init`](/commands/init).
