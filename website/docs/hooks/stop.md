---
sidebar_position: 3
title: Stop — evidence stop gate
description: Keeps an active DeliveryIQ workflow moving instead of ending mid-flight.
---

# Stop: evidence stop gate

## Event

`Stop` — fires at the end of each Claude Code turn.

## Purpose

Long runs shouldn't need a human typing "continue". While a `/deliveryiq:deliver` graph or a `/deliveryiq:complete-project` run still has work to do, this hook blocks the stop and sends Claude back to the ledger. Approval checkpoints, blocked runs and questions to the user still end the turn.

## Behavior

`hook-stop-gate.mjs` looks at `.claude/deliveryiq/state.json` and every `.claude/deliveryiq/completion/<runId>/state.json`. It only considers ledgers written **during the current session** (since the transcript's first timestamp), so an old run left active in the repository never hijacks an unrelated session.

A [batch plan](/usage/batch-delivery) counts as a ledger too when no delivery graph is active, so the gap between two batches does not end the run.

A ledger is unfinished when its status is `active` and it is not at a deliberate stopping point: graph node `approve` or `done`, or completion phase `awaiting-approval` or `done`. When at least one is unfinished, the hook returns `decision: "block"` with a reason that names each run and its node or phase. That tells Claude to keep going, record evidence, and transition through the state script.

It lets the turn end when:

- Claude's last message ends with a question, which is a real escalation to the user;
- neither the ledgers, `HEAD`, nor the working tree changed across two consecutive nudges (the run is stuck, not progressing);
- the run reached `autoContinue.maxNudges` nudges for the current milestone (default 5);
- a tracked verification run or heavy job is in progress: waiting is not completion, so neither this hook nor the completion gate nudges or blocks, and waiting never counts as passing;
- the [handoff reminder](#optional-handoff-reminder) threshold is reached, so the reminder can ask for a handoff instead;
- it is disabled.

It deliberately ignores `stop_hook_active`, which would cap it at one nudge per human turn. Its per-session counter, kept in the OS temp directory, bounds the loop instead.

## Configuration

| Setting | Effect |
| --- | --- |
| `autoContinue.enabled: false` in [`deliveryiq.json`](/configuration/deliveryiq-json) | Turns it off for the repository. |
| `autoContinue.maxNudges` (1–200, default 5) | Nudge cap per milestone. |
| `DELIVERYIQ_NO_AUTOCONTINUE=1` | Turns it off for the session. |
| A `.claude/deliveryiq/.no-autocontinue` file | Turns it off for the repository without editing config, for example mid-run. |

The hook keeps a run going within one session. A run that stops because the usage limit was hit, or that ends with a [handoff](/commands/handoff), still needs a new session: `/deliveryiq:resume`, `/deliveryiq:handoff resume`, or `/loop /deliveryiq:resume` to retry on an interval.

## Failure behavior

If there is no transcript, no ledger, an unparsable ledger, or the counter can't be written, the hook does nothing. It fails open, never blocking a stop it can't bound.

## Completion gate (`hook-verify-gate.mjs`)

A third script on the same event, active only while a [task contract](/advanced/task-contract-and-verification) is `active`. When Claude ends a turn **claiming completion** ("done", "implemented", "tests pass") while a required verification check is failing, stale (code changed since it ran), skipped or never run, it blocks the stop and lists exactly what is unverified. It never runs checks itself and never fires on a question or a progress note. It is bounded by `verification.maxRepairAttempts`, `maxNoProgress` and `maxRepeatedFailures`; at a limit it writes a checkpoint, marks the contract `blocked` with the evidence, and lets the turn end. Recover with `task-contract.mjs unblock`, or disable it with `verification.gateOnStop: false` or `DELIVERYIQ_NO_VERIFY_GATE=1`. If the gate itself breaks, it says so in a visible message and never reports success.

With a contract whose plan approval is `auto`, the evidence stop gate also keeps the run going through the `approve` node instead of stopping there.

## Optional handoff reminder

A second, independent script on the same event, `hook-handoff-reminder.mjs`, is **inert unless you configure a threshold**. Set `handoff.contextBudget.warnAtTokens` in [`deliveryiq.json`](/configuration/deliveryiq-json), or the `DELIVERYIQ_HANDOFF_WARN_TOKENS` environment variable.

Claude Code doesn't expose the model's context-window size or remaining tokens to hooks. The script reads the most recent main-conversation API usage recorded in the session transcript and treats it as an **approximate** current context size. When that reaches the threshold, it blocks the stop once, with a reason asking Claude to refresh the [handoff](/commands/handoff) and then end the turn. It asks again only when usage grows by another 25% of the threshold, per session.

It respects `stop_hook_active`, never writes a handoff itself, never runs on tool calls, and does nothing when usage isn't recorded. Its only file is a small marker at `.claude/deliveryiq/handoffs/.reminders.json`.

## Related

[Workflow state](/architecture/workflow-state), [Resume](/commands/resume), [Handoff](/commands/handoff).
