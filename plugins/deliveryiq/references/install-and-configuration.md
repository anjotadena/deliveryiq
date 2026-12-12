# Configuration, install and rollback

Not needed during a delivery run. Read it when configuring a repository, installing hooks without the plugin, or rolling back.

## Task-contract configuration

All optional, in `.claude/deliveryiq.json` (validated and bounded by `scaffold-repo.mjs verify`; defaults shown):

```json
{
  "version": 1,
  "verification": { "maxRepairAttempts": 3, "maxNoProgress": 2, "maxRepeatedFailures": 3, "checkTimeoutSeconds": 600, "gateOnStop": true },
  "exploration":  { "maxFiles": 40, "maxSearches": 60 },
  "loops":        { "identicalAttemptLimit": 3, "correctionLimit": 3, "driftLimit": 3 },
  "checkpoint":   { "keep": 5, "retainDays": 30 },
  "autonomy":     { "planApproval": "auto", "highRiskPaths": ["src/billing/**"], "permissionMode": "autonomous" }
}
```

`autonomy.permissionMode` only tightens; leaving it out keeps the default, `autonomous` (`auto` is accepted as an alias). The user chooses the mode in their own settings (`~/.claude/settings.json`; `.claude/settings.local.json` for one repository); nothing needs setting for autonomous delivery. To opt into a stricter mode:

```json
{ "env": { "DELIVERYIQ_PERMISSION_MODE": "supervised" } }
```

Modes: `autonomous` (routine delivery runs without DeliveryIQ prompts), `supervised` (pushes, PRs and sends need a grant), `strict` (every mutation asks), `unrestricted` (DeliveryIQ never asks; its denials and Claude Code's own rules still apply). The decision matrix is in [task contract](task-contract.md#autonomy-boundaries-permission-modes-and-standing-authorization).

The keys DeliveryIQ uses while delivering (`provider`, `routing`, `qualityGates`, `heavyJobs`, `ci`, `models`) are in the [repository adapter](repository-adapter.md). `batch` and `worktrees` are in [batch delivery](batch-delivery.md#configuration).

## Keys read only by the DeliveryIQ CLI

The plugin never reads these.

- `completion.requiredChecks` (at most 50 non-empty strings of at most 200 characters) names the CI checks that must pass on the resulting target-branch commit before `deliveryiq pipeline status|watch` reports a merged pull request as closable: each entry is a workflow file (`.github/workflows/ci.yml`, or just `ci.yml`) or the exact name of a check run; a workflow is never matched by its name. It is merged (union, after the user's `pipeline.json` and before the branch-protection required checks) and read only for a trusted repository; an empty set is reported as `missing-configuration`, never as success.
- `hooks` lists executable hooks for `deliveryiq run`. Each entry is `{ id, event, argv, kind, timeoutMs, onFailure }`: `argv` is the command and its arguments (no shell), `event` is one of `run.started`, `node.before-enter`, `tool.before`, `tool.after`, `node.completed`, `approval.requested`, `run.finished`, `kind` is `validate` (may only tighten a guard decision, and only on the blocking events `node.before-enter` and `tool.before`) or `log` (observe only), `timeoutMs` is 1-30000, and `onFailure` is `block` or `ignore`. The CLI loads them only for a trusted repository (`deliveryiq trust grant`); a change to the file makes the repository untrusted again.

See the CLI pipeline and hooks guides in the documentation website.

## Install, update, migrate, roll back

- **Plugin users:** update the plugin; `hooks/hooks.json` is the single source and Claude Code loads it, so hooks cannot duplicate. Run `/reload-plugins`. No data migration: every new file is created on first use, `state.json` is unchanged apart from an optional `skipReason`, and a repository without a contract behaves as in 0.6.
- **Settings-level install** (plugin cannot be enabled): `node scripts/install-hooks.mjs install [--settings <file>]`. It replaces DeliveryIQ-owned entries by script name, preserves every other setting and hook, is a no-op when repeated, and saves `<file>.deliveryiq-backup` once. Do not combine it with the enabled plugin. Re-run after updating to refresh paths.
- **Roll back:** `install-hooks.mjs remove` (or restore the backup); for the plugin, pin the previous version. Delete `.claude/deliveryiq/contract.json`, `verification/`, `checkpoint*` to forget task state; config keys can simply be removed.
- **0.10 behavior change:** the default permission mode is `autonomous`: commits, feature-branch pushes, PR and work-item updates no longer ask, and a critical (not irreversible) plan is approved after an independent review instead of by a person. Set `DELIVERYIQ_PERMISSION_MODE=supervised` for the 0.9 behavior. Update the plugin, then restart Claude Code (hooks load at session start).
- **Breaking change (0.7):** with an active contract, `approve --auto` and the guard's contract-aware asks apply, and `deliver` no longer waits for a human at plan approval unless the risk tier or `autonomy.planApproval: "human"` requires it. Without a contract the human approval gate is unchanged.
