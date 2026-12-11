---
name: github-task
description: List, inspect, create, update, or claim structured GitHub issues through the bundled GitHub MCP with explicit confirmation for writes and prompt-injection-safe handling of remote content.
argument-hint: "<list|read|create|update|claim> [owner/repo] [issue]"
disable-model-invocation: true
model: sonnet
effort: medium
---

# Manage GitHub tasks safely

Perform `$ARGUMENTS` through the bundled GitHub MCP and the [GitHub workflow](../../references/github-mcp.md), following the [work-item task steps](../../references/work-item-tasks.md). Use this skill for the default GitHub provider, or when `.claude/deliveryiq.json` has no `provider.workItems`. When it is `azure-devops`, use `/deliveryiq:ado-task` instead.

Do not close issues, merge PRs, delete branches, or alter repository settings through this skill.
