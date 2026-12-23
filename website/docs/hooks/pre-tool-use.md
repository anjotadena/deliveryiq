---
sidebar_position: 2
title: PreToolUse — destructive-command guard
description: Blocks a fixed list of destructive shell commands before they run.
---

# PreToolUse: destructive-command guard

## Event

`PreToolUse`, matched against the `Bash` and `PowerShell` tools.

## Purpose

Blocks a small, fixed set of known high-impact shell commands before they execute — defense in depth against accidental or induced data loss, not a complete safety system.

## Behavior

`hook-guard.mjs` reads the tool's proposed command from the hook payload and first separates what the command runs from text it only carries. A heredoc body written to a file, a PR description, or the strings inside a Python or Node script that cannot start a process are data. The guard does not match keywords in them, so editing documentation *about* authorization, `git reset` or force pushes never trips it. A shell body (`bash -c`, `eval`, a heredoc fed to a shell) is analyzed as commands. A script that can start a process, or a heredoc whose reader is unknown, keeps every check. The executed text is then tested against a fixed list of patterns. On a match, the guard returns a `PreToolUse` `permissionDecision: "deny"` with a human-readable reason; otherwise the tool call proceeds unmodified.

## What it blocks

| Command pattern | Reason |
| --- | --- |
| A hard Git reset | Can destroy uncommitted work |
| A forced Git clean | Can delete untracked files |
| A bulk Git checkout/restore of `.` | Can discard user changes |
| A forced Git push (`--force`, `--force-with-lease`, `-f`) | Force-push requires an explicit manual operation |
| Recursive-force `rm` against `/`, `~`, `..`, `$HOME` | Broad recursive deletion is prohibited |
| Recursive-force `Remove-Item` against a root path | Broad recursive PowerShell deletion is prohibited |
| Dropping a database/schema, or truncating a table | Destructive database operations require a separate approved runbook |
| A global forced Docker system prune | Global Docker pruning can remove unrelated data |
| Deleting a Kubernetes namespace | Namespace deletion is outside autonomous coding scope |
| Terraform's destroy command | Infrastructure destruction is outside autonomous coding scope |
| A forced `git worktree remove` | Discards the worktree's uncommitted work; `worktree.mjs cleanup` keeps worktrees with unique work |
| A recursive delete of a `.git` directory, or of `*` (`rm -r`, `Remove-Item -Recurse`, `rd /s`) | Deletes the repository's history, or everything in the working directory. `rm -rf node_modules` and other build output are not affected |
| Sending a credentials file (`.env`, `.env.*`, SSH keys, `.npmrc`, `.netrc`, `credentials.json`, `*.pem`, `*.key`) to a non-local host with `curl`, `wget`, `Invoke-RestMethod`, `scp`, `rsync` or `nc` | No delivery step needs it. Templates such as `.env.example` and local hosts are not affected |
| Writing, copying over, or deleting `.claude/deliveryiq/contract.json`, `state.json`, `authorization.json` or `standing-authorization.json` | These approval records are written only by the DeliveryIQ scripts; a direct write would forge approval. Reading them is fine |
| During an active task contract, writing `.claude/settings.json`, `.claude/settings.local.json`, managed settings, or an installed plugin's `hooks.json` | An autonomous delivery does not change permission controls; you do |
| In an agent defined without Edit and Write (architect, failure-analyst, repo-analyzer, requirements-challenger, scaffold-architect, scaffold-auditor, security-reviewer, staff-reviewer, verification-engineer): a command that writes a file outside temporary directories, changes Git state (`commit`, `checkout`, `stash`, `push`, …) or acts outside the repository (PR, issue, publish, deploy, send) | These agents review, analyze or verify. They may still run tests, builds and the application, and read Git history. The guard identifies the agent from the hook payload's `agent_type` |

## Permission modes

What the guard asks about depends on one setting, the permission mode. It defaults to `autonomous` (`auto` is accepted as an alias), so nothing needs configuring; set it only to opt into a stricter mode. Denials apply in every mode.

| | autonomous (default) | supervised | strict | unrestricted |
| --- | --- | --- | --- | --- |
| Edits, scripts, builds, tests, installs, local tools | runs | runs | **asks** (reads run) | runs |
| `git commit` | runs | runs | asks unless granted | runs |
| Push a feature branch, open or update the PR, update the work item | runs | asks unless granted | asks unless granted | runs |
| Publish a package, send data to a non-local host, `gh workflow run` | asks unless granted | asks unless granted | asks unless granted | runs |
| Push to `main`/`master`, `gh pr merge`, deploy, production data, reading `.env` or keys | **asks** | asks | asks | runs |
| Recording an authorization grant | asks | asks | asks | runs |
| Destructive commands, forged approval records, permission-setting changes during a delivery | **denied** | denied | denied | denied |

"Runs" means DeliveryIQ stays silent and Claude Code's own permission rules decide; DeliveryIQ never returns `allow`. "Granted" means the user granted that action for the task (`--auto-pr`, `task-contract.mjs authorize`, or a standing authorization). Without an active task contract DeliveryIQ is not delivering, so it asks only about default-branch pushes, reading credentials, and grants (and mutations in strict mode). Reading a credentials file covers `cat`, `grep`, `sed`, `Get-Content` and similar readers of `.env` (not `.env.example`), keys, `.npmrc` and `.netrc`.

Set the mode in your own settings: `~/.claude/settings.json`, or `.claude/settings.local.json` for one repository.

```json
{ "env": { "DELIVERYIQ_PERMISSION_MODE": "supervised" } }
```

A repository can require a stricter mode with `autonomy.permissionMode` in [`.claude/deliveryiq.json`](/configuration/deliveryiq-json). It can never loosen yours, and a committed `.claude/settings.json` cannot select `unrestricted`. Every agent and subagent of a delivery reads the same task contract, which records the mode in effect. Approval is given once, at the start, not per step.

Grant recording is detected only when a command actually runs one of these:

- `task-contract.mjs authorize`
- `task-contract.mjs standing grant`
- `task-contract.mjs init --authorize` or `init --auto-pr`
- `claude-config.mjs grant`

They are caught directly or inside `bash -c`. A script that starts a process and names one of these commands also gets the prompt, because its effect cannot be established. Mentioning these commands in documentation, tests, heredocs or a commit message never prompts. Set `DELIVERYIQ_ALLOW_DEFAULT_BRANCH_PUSH=1` to stop the default-branch push question for a session.

## Configuration

The block list is fixed in the plugin; the only setting is the [permission mode](#permission-modes). Setting the environment variable `DELIVERYIQ_DISABLE_DESTRUCTIVE_GUARD=1` disables the guard entirely; this exists for the plugin's own test suite, not as a normal operational escape hatch. While it is set, every session starts with a warning that names the variable, `node scripts/hook-guard.mjs --status` (run by `/deliveryiq:doctor`) fails, and a high-risk plan cannot be approved automatically. Do not disable it to get past a workflow obstacle — see [Security](/repositories/repository-integration#github-token-posture).

## Failure behavior

A blocked command never runs; Claude receives the denial reason and continues with a reversible alternative. The hook itself fails safe (returns "not blocked") if it cannot parse its input.

## Related

DeliveryIQ wires a second, independent `PreToolUse` hook for file-write tools — see [Workstream ownership guard](/hooks/ownership-guard). Also: [Git and change safety](/repositories/repository-integration#git-and-change-safety), [Stop hook](/hooks/stop).
