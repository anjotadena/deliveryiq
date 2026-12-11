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
/deliveryiq:sync [--grant <enhance|optimize> <scopes>] [--migrate] [--force-refresh]
```

## Options

| Flag | Effect |
| --- | --- |
| `--grant <mode> <scopes>` | Records **your** authorization locally (see [Integration modes](/repositories/integration-modes)). Scopes: `create`, `managed`, `user-owned`, `remove`. |
| `--migrate` | Applies the [Asterweave migration](/getting-started/migrating-from-asterweave) when a legacy layout is present; without it the plan is only shown. |
| `--force-refresh` | Recompute every profile section instead of only stale ones. |

## What happens

1. `repo-profile.mjs refresh` recomputes only profile sections (stack and commands, configuration audit, domains) whose input fingerprints changed.
2. `scaffold-repo.mjs verify` and `claude-config.mjs audit` detect managed-artifact drift, broken routes and conflicts. A generated file you edited becomes user-owned and is never overwritten. The read-only report (classifications, confirmed conflicts, capability providers, domain coverage, always-loaded context size) is also what [`/deliveryiq:audit`](/commands/audit) runs, with nothing applied.
3. In the default `integrate` mode it stops and reports. In `enhance` or `optimize` it applies, one by one, only changes `claude-config.mjs authorize` allows, as the smallest edit that works, and shows the Git diff. Rollback is `git restore`.
4. Permission policy, credentials, personal and managed settings, `.mcp.json` and `CLAUDE.local.md` are never modified in any mode.

## Files modified

Only within granted scopes, plus the gitignored `.claude/deliveryiq/profile.json` cache.

## Related commands

[`/deliveryiq:audit`](/commands/audit), [`/deliveryiq:doctor`](/commands/doctor).
