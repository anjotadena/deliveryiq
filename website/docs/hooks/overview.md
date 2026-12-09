---
sidebar_position: 1
title: Hooks overview
description: Prompts guide. Hooks enforce. DeliveryIQ's deterministic hooks.
---

# Hooks

Prompts guide; hooks **enforce**. A hook is a plain Node.js script wired to a Claude Code lifecycle event through `plugins/deliveryiq/hooks/hooks.json`. DeliveryIQ ships enforcement hooks for commands, edits, completion and long-session state, plus one opt-in reminder on the `Stop` event.

The complete, authoritative list is `plugins/deliveryiq/hooks/hooks.json`; each hook is a `node` script under `plugins/deliveryiq/scripts/`.

:::note Everything is inert without a task contract
The task-state hooks (`PostToolUse`, `PostToolUseFailure`, `PreCompact`, `SessionStart`) and the completion gate do nothing, and load nothing heavy, until `task-contract.mjs init` has created `.claude/deliveryiq/contract.json`. A repository that does not use the task contract behaves as before. See [Task contract and verification](/advanced/task-contract-and-verification).
:::

## The hooks

| Hook | Event | Purpose |
| --- | --- | --- |
| [Destructive-command guard](/hooks/pre-tool-use) | `PreToolUse`, matching `Bash`/`PowerShell` | Blocks a fixed list of known high-impact shell commands before they run, and asks before a push to `main`/`master`. |
| [Workstream ownership guard](/hooks/ownership-guard) | `PreToolUse`, matching `Edit`/`Write`/`NotebookEdit` | Blocks a [`/deliveryiq:complete-project`](/commands/complete-project) worker from writing outside its assigned module boundary. Inert in every other session. |
| [Task authorization](/advanced/task-contract-and-verification#autonomy-boundaries) | `PreToolUse`, same guard script | With an active task contract, asks before a commit, push, PR, publish or third-party write the user has not granted, and always before merge, deploy, production data or credential access. Only ever adds an `ask`. |
| [Completion gate](/advanced/task-contract-and-verification#bounded-loops) | `Stop` | Blocks a "done" claim while required verification is failing, stale or missing. Bounded; checkpoints and exits at its limits. |
| [Task state](/advanced/task-contract-and-verification#checkpoint-and-resume) | `PreCompact`, `SessionStart`, `PostToolUse`, `PostToolUseFailure` | Checkpoints before compaction, offers a revalidated resume brief, bounds exploration, flags scope drift and repeated failures. |
| [Evidence stop gate](/hooks/stop) | `Stop` | Auto-continues an active `deliver` graph or `complete-project` run this session is driving, so it doesn't wait for a human "continue". |
| [Handoff reminder](/hooks/stop#optional-handoff-reminder) | `Stop` | Opt-in. When recorded context usage reaches a configured threshold, it asks once for a [handoff](/commands/handoff) refresh. Inert by default. |

## Defense in depth, not a complete safety system

The destructive-command hook is not a complete shell parser or a substitute for Claude Code permissions and sandboxing. It blocks a known, fixed set of high-impact operations, and is not meant to be disabled to work around an implementation problem. Continue to use Claude Code permissions, sandboxing, branch protection, required checks, CODEOWNERS, and human review alongside it.

## Related

[Repository scaffolding](/repositories/scaffolding) explains why DeliveryIQ's own scaffolder avoids proposing a second, competing hook for enforcement it already provides.
