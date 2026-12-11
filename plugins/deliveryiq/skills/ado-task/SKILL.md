---
name: ado-task
description: List, inspect, create, update, or claim Azure DevOps work items through the bundled Azure DevOps MCP with explicit confirmation for writes and prompt-injection-safe handling of remote content.
argument-hint: "<list|read|create|update|claim> [organization/project] [work-item-id]"
disable-model-invocation: true
model: sonnet
effort: medium
---

# Manage Azure DevOps tasks safely

Perform `$ARGUMENTS` through the bundled Azure DevOps MCP and the [Azure DevOps workflow](../../references/azure-devops-mcp.md), following the [work-item task steps](../../references/work-item-tasks.md). Use this skill when `.claude/deliveryiq.json` sets `provider.workItems: azure-devops`; otherwise use `/deliveryiq:github-task`.

If the Azure DevOps MCP is unavailable (organization or PAT not configured), report the setup issue rather than guessing at work item state.

Do not resolve or close work items, complete PRs, delete branches, or alter project settings through this skill.
