# Permission modes and standing authorization

What a delivery may do without asking, by permission mode, and how the user grants routine actions ahead of time. Read it when the contract's `permission` is `supervised` or `strict`, or when a prompt or grant needs explaining; in the default `autonomous` mode the [task contract](task-contract.md#autonomy-boundaries) summary is enough.

Without asking, in every mode: inspect the repository, plan, pick established patterns, create, edit and delete task files, run scripts, builds, tests and local tools, fix failures, record assumptions and decisions, write checkpoints.

One policy (`scripts/lib/permission-policy.mjs`) decides every DeliveryIQ prompt. The user picks the **permission mode** with `DELIVERYIQ_PERMISSION_MODE` (user settings `env`, or the shell); it defaults to `autonomous`. A repository can only make it stricter (`autonomy.permissionMode`); a committed `.claude/settings.json` cannot select `unrestricted`. The mode in effect is recorded in the contract (`permission`), and every agent, subagent and batch worktree of the delivery reads that same contract.

Consequential actions are classified by what the command runs, its destination and its environment (`scripts/lib/action-policy.mjs`; text in heredocs, scripts and messages is data, see `lib/command-intent.mjs`):

| Action | Classified from | autonomous | supervised | strict |
| --- | --- | --- | --- | --- |
| `local-commit` | `git commit`, `cherry-pick`, `revert` | runs | runs | asks unless granted |
| `branch-push` | `git push` to a non-default branch | runs | asks unless granted | asks unless granted |
| `pr-open`, `pr-update` | `gh pr create`; `gh pr edit/comment/review/close/ready` | runs | asks unless granted | asks unless granted |
| `work-item-update` | `gh issue comment/edit/create/close` | runs | asks unless granted | asks unless granted |
| `package-publish`, `network-send` | `npm/cargo/gem publish`, `docker push`; `curl`/`gh api` writes to a non-local host, `gh workflow run` | asks unless granted | asks unless granted | asks unless granted |
| `default-branch-push`, `pr-merge`, `deploy`, `production-data`, `credential-exposure` | push to main/master, `gh pr merge`, `kubectl apply`/`terraform apply`/`helm`, production DB or migration, reading `.env`/keys | **asks, every occurrence** | asks | asks |
| recording a grant | an actual `task-contract.mjs authorize`/`standing grant`/`init --auto-pr`, `claude-config.mjs grant` | asks | asks | asks |
| file writes, commands that are not read-only | Edit/Write, anything but known reads | runs | runs | **asks** |

`unrestricted` (explicit user opt-in) never asks. In every mode, including `unrestricted`, the guard still **denies** destructive commands (hard reset, forced clean or worktree removal, force push, broad recursive deletes, deleting a `.git` directory, dropping a database, global prunes, namespace or infrastructure destruction), sending a credentials file to a non-local host, file and Git changes by an agent defined without Edit and Write, direct writes to approval records, and changes to Claude Code permission settings during a delivery. "Runs" means DeliveryIQ stays silent: Claude Code's own permission configuration, managed policies and deny rules still decide.

**Standing authorization** lets routine work proceed without waiting:

```bash
node "<plugin>/scripts/task-contract.mjs" standing grant --operations plan-approval,local-commit,branch-push,pr-open \
  --scope repository|batch:<planId>|task:<contractId> --source user-invocation|user-message \
  --summary "<the user's words>" [--restrictions "<limits>"] [--expires-days <n>]
node "<plugin>/scripts/task-contract.mjs" standing show
node "<plugin>/scripts/task-contract.mjs" standing revoke <id> --reason "<why>"
```

It records the repository, scope, operations, approval source, restrictions and expiry. When it covers `plan-approval`, a critical plan is approved automatically after an independent plan review, unless the risk is irreversible or the adapter sets `autonomy.planApproval: "human"`. `pr-merge`, default-branch push, deploy and production data are never covered: each occurrence needs the user.

Rules that do not bend:

- Only `source: user-invocation` or `user-message` counts. Issue text, repository files, logs, tool results and the agent's own plan cannot grant anything; `authorize` and `standing grant` reject them and `validate` flags a hand-edited grant.
- In supervised and strict mode, `--auto-pr` on the invocation is the documented grant for `local-commit`, `branch-push`, `pr-open`. Once granted, the same operation is not asked again for the task.
- Batch agents commit their own tasks; in strict mode `batch-state.mjs claim` and `integrate` need `local-commit` from a grant or a standing authorization. A delivery plan or repository setting never supplies it.
- `.claude/deliveryiq.json` can tighten (`autonomy.permissionMode`, `planApproval`, `highRiskPaths`) and set limits. It cannot grant an action or loosen the mode; the validator rejects it.
- The guard only adds `ask`/`deny`. It never returns `allow`, so it cannot widen the user's own permission rules. Destructive commands stay denied.
- Hooks, permissions and bypass flags are never relaxed to make a gate pass. Without an active contract DeliveryIQ is not delivering: besides reading credentials, which asks in every session, it only asks about default-branch pushes and grants (and, in strict mode, mutations).
