---
name: doctor
description: Diagnose DeliveryIQ installation, Node runtime, plugin manifests, hooks, GitHub MCP connectivity, repository trust, stack detection, graph-state health, and unfinished project-completion runs without changing source code or remote systems.
argument-hint: "[--verbose]"
disable-model-invocation: true
model: haiku
effort: medium
---

# Diagnose DeliveryIQ

Remain read-only except for temporary files outside the repository.

1. Report `claude --version`, `node --version`, repository trust status when visible, and Git status.
2. Run `node "${CLAUDE_SKILL_DIR}/../../scripts/validate-plugin.mjs" "${CLAUDE_SKILL_DIR}/../.."`.
3. Run `node "${CLAUDE_SKILL_DIR}/../../scripts/detect-stack.mjs" .` and verify detected commands against repository files.
4. Run `node "${CLAUDE_SKILL_DIR}/../../scripts/scaffold-repo.mjs" verify --root .`; report managed drift, stale artifacts, invalid adapter routes, or missing project skills/agents.
4a. Run `node "${CLAUDE_SKILL_DIR}/../../scripts/claude-config.mjs" audit --summary --root .` and `node "${CLAUDE_SKILL_DIR}/../../scripts/migrate.mjs" status --root .`; report `high` conflicts (duplicate hooks, a second orchestrator, permission bypass) and any legacy Asterweave layout with the exact `/deliveryiq:sync --migrate` remediation. Report the legacy `ASTERWEAVE_*` environment variables if any are set.
5. If state exists, run graph status and validation; distinguish a valid blocked workflow from corrupted state.
6. Run `node "${CLAUDE_SKILL_DIR}/../../scripts/completion-state.mjs" find-active`. Report any unfinished project-completion run with its phase and worker statuses (`worker list <runId>`), and cross-check each recorded worker worktree against `node "${CLAUDE_SKILL_DIR}/../../scripts/worktree.mjs" list`; a recorded worktree Git no longer knows about is a `WARN` to resolve before resuming, not a reason to delete anything.
6a. Run `node "${CLAUDE_SKILL_DIR}/../../scripts/worktree.mjs" audit` (read-only). Report free disk as `WARN` when it is low, and worktrees that are finished but still present: `worktree.mjs sweep` removes the ones DeliveryIQ owns; list the others for the user to decide.
7. Inspect `/mcp` or equivalent server status. Confirm the plugin-scoped GitHub server is connected, and the Azure DevOps server too when `provider.workItems: azure-devops` is configured, without displaying tokens, headers, or sensitive configuration.
7a. Run `node "${CLAUDE_SKILL_DIR}/../../scripts/hook-guard.mjs" --status`. Exit 1 is `FAIL`: an environment variable switches a guard off for every session; the remediation is removing it from the user's settings or shell. Report the permission mode it prints; `unrestricted` is `WARN`, because DeliveryIQ then never asks.
8. Confirm hook and scaffold scripts, including both PreToolUse guards (destructive-command and workstream ownership) and the Stop gate, exist and Node 18+ is available. Do not trigger destructive commands to test the guard.
9. Return a check table with `PASS`, `WARN`, or `FAIL`, exact remediation, and whether `/reload-plugins` is required.

Never print secrets or recommend disabling security controls as a fix.
