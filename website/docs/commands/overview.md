---
sidebar_position: 1
title: Command overview
description: "All twenty-one /deliveryiq: commands, what they do, and when to use each."
---

# Command overview

Every DeliveryIQ command is a Claude Code skill under the `/deliveryiq:` namespace. Most are also invoked automatically by `/deliveryiq:deliver`'s graph nodes — you can run them individually when you want a single stage without the full pipeline.

| Command | Purpose | Model / effort |
| --- | --- | --- |
| [`/deliveryiq:init`](/commands/init) | Analyze and generate/refresh repository-specific Claude Code context | opus / high |
| [`/deliveryiq:analyze`](/commands/analyze) | Read-only repository and impact analysis | sonnet / high |
| [`/deliveryiq:challenge`](/commands/challenge) | Requirements/design challenge (the "grill" step; there is no separate `grill` command) | opus / high |
| [`/deliveryiq:plan`](/commands/plan) | Approval-ready implementation DAG | opus / high |
| [`/deliveryiq:implement`](/commands/implement) | Execute an approved plan | sonnet / high |
| [`/deliveryiq:test`](/commands/test) | Add and run unit and integration/contract tests | sonnet / high |
| [`/deliveryiq:verify`](/commands/verify) | Verify real observable behavior | sonnet / high |
| [`/deliveryiq:review`](/commands/review) | Independent staff and security review | opus / high |
| [`/deliveryiq:submit-pr`](/commands/submit-pr) | Commit, push, and create/update a PR after gates pass | sonnet / high |
| [`/deliveryiq:deliver`](/commands/deliver) | Run the full intake → PR graph | opus / high |
| [`/deliveryiq:complete-project`](/commands/complete-project) | Audit an existing repository and drive its remaining modules to completion with parallel workstreams | opus / high |
| [`/deliveryiq:daily`](/commands/daily) | Triage and pick up assigned work | sonnet / medium |
| [`/deliveryiq:github-task`](/commands/github-task) | `list`, `read`, `create`, `update`, `claim` on GitHub issues | sonnet / medium |
| [`/deliveryiq:ado-task`](/commands/ado-task) | `list`, `read`, `create`, `update`, `claim` on Azure DevOps work items | sonnet / medium |
| [`/deliveryiq:resume`](/commands/resume) | Resume durable local graph state | sonnet / medium |
| [`/deliveryiq:handoff`](/commands/handoff) | `create`, `resume`, `status` an evidence-labeled session handoff | sonnet / high |
| [`/deliveryiq:retro`](/commands/retro) | Improve the workflow from its event ledger | sonnet / high |
| [`/deliveryiq:doctor`](/commands/doctor) | Diagnose plugin, state, hooks, stack, MCP, configuration conflicts and legacy layout | haiku / medium |
| [`/deliveryiq:audit`](/commands/audit) | Audit the repository's existing Claude Code configuration (read-only) | sonnet / medium |
| [`/deliveryiq:sync`](/commands/sync) | Refresh the profile, detect drift, apply only authorized improvements, migrate from Asterweave | sonnet / medium |
| [`/deliveryiq:status`](/commands/status) | One-screen delivery state (read-only) | haiku / low |
| [`/deliveryiq:doc-coauthoring`](/commands/doc-coauthoring) | Create, audit or update documentation from repository evidence, review scaled to risk | session / medium |

Use the individual stages when you don't want the complete workflow — see [When to use each command](/usage/overview#when-to-use-each-command) for a task-oriented version of this table.

:::note No standalone "bootstrap", "security-review", or "resolve-pr-comments" commands
Some names circulating informally don't match the plugin's actual command set. Repository setup is `/deliveryiq:init`, not `bootstrap`. Security review runs automatically as a second, independent pass inside `/deliveryiq:review` — there is no separate `security-review` command. PR comment triage is the `resolve-review-comments` **graph node**, run automatically inside `/deliveryiq:deliver` (and resumable with `/deliveryiq:resume`); there is no standalone `resolve-pr-comments` command. This page and the rest of the docs use only commands that exist.
:::

## Related

[Skill vs. agent](/concepts/core-concepts#command-skill) explains how a command relates to the specialist agents it delegates to.
