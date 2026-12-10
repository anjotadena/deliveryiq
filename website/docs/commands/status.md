---
sidebar_position: 20
title: /deliveryiq:status
description: One-screen delivery state; read-only.
---

# `/deliveryiq:status`

## Purpose

Summarizes, in a few lines, where a delivery stands: branch and uncommitted work, graph node and blocker, task contract and risk tier, each required check's evidence (passed, failed, or stale because its inputs changed), the batches of a [delivery plan](/usage/batch-delivery) with blocked and deferred tasks, DeliveryIQ worktrees and free disk, stale profile sections, the effective integration mode, and any pending Asterweave migration.

## Syntax

```text
/deliveryiq:status
```

## What happens

Runs the read-only status commands of `graph-state.mjs`, `task-contract.mjs`, `verification-registry.mjs`, `batch-state.mjs`, `worktree.mjs`, `repo-profile.mjs`, `claude-config.mjs authority` and `migrate.mjs`, skips any with no state, and ends with the most useful next command.

## Files modified

None.

## Related commands

[`/deliveryiq:resume`](/commands/resume) continues paused work; [`/deliveryiq:doctor`](/commands/doctor) diagnoses the installation.
