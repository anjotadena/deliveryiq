---
sidebar_position: 1
title: How to use DeliveryIQ
description: The normal mental model and the simplest day-to-day flow.
---

# How to use DeliveryIQ

## The mental model

**You** choose *what* to work on. **DeliveryIQ** handles *how* the delivery workflow runs. The repository's **`.claude/`** tells DeliveryIQ *how this codebase works*. **Specifications** (when a repository has them) define *what the change must accomplish*.

```text
Open repository
        ↓
/deliveryiq:scaffold        (once, when adopting or realigning)
        ↓
Review detected project context
        ↓
/deliveryiq:deliver <work-item>
        ↓
Review the final PR
```

That is the entire normal flow. Everything else in this documentation is detail for when you need it.

## When to scaffold

Run [`/deliveryiq:scaffold`](/commands/scaffold):

- when onboarding DeliveryIQ into a repository for the first time;
- when the repository's architecture changes significantly;
- when `.claude/` has visibly gone stale (wrong commands, outdated conventions);
- when upgrading repository integration conventions after a major DeliveryIQ version change.

It should **not** normally run before every ticket once the repository is already aligned — see [Repository maintenance](/usage/repository-maintenance) for the signals that mean it's time to run it again.

## When to use each command

| Situation | Command |
| --- | --- |
| First time using DeliveryIQ in a repository | [`/deliveryiq:scaffold`](/commands/scaffold) |
| Repository structure changed meaningfully | [`/deliveryiq:scaffold --refresh`](/commands/scaffold) |
| Check repository alignment without changing anything | [`/deliveryiq:scaffold --check`](/commands/scaffold) |
| Understand a ticket before committing to a plan | [`/deliveryiq:analyze`](/commands/analyze) then [`/deliveryiq:challenge`](/commands/challenge) |
| Full end-to-end delivery | [`/deliveryiq:deliver <id>`](/commands/deliver) |
| Finish a half-built repository, module by module, in parallel | [`/deliveryiq:complete-project`](/commands/complete-project) |
| Review code you (or someone else) wrote manually | [`/deliveryiq:review`](/commands/review) |
| Resume interrupted work | [`/deliveryiq:resume`](/commands/resume) |
| Move a long session's task to a fresh session | [`/deliveryiq:handoff`](/commands/handoff), then `/deliveryiq:handoff resume` |
| Triage what to work on today | [`/deliveryiq:daily`](/commands/daily) |
| Check plugin/repository health | [`/deliveryiq:doctor`](/commands/doctor) |
| Learn from a completed/blocked workflow | [`/deliveryiq:retro`](/commands/retro) |

See the full [command overview](/commands/overview) for all eighteen.

## What DeliveryIQ automates vs. what stays yours

See [Manual vs. autonomous responsibility](/usage/starting-new-work#manual-vs-autonomous-responsibility) for the detailed split. In short: DeliveryIQ reduces routine interaction — repository discovery, planning mechanics, implementation, testing, verification, review routing, PR mechanics, CI monitoring — but never removes your ownership of intent: ambiguous product decisions, high-risk or destructive actions, and major architecture changes always pause for you.

## Anti-patterns

Avoid:

- Running `/deliveryiq:scaffold` before every ticket unnecessarily.
- Duplicating DeliveryIQ's generic agents or workflows inside a repository's `.claude/`.
- Putting business requirements in `CLAUDE.md` instead of `specs/`.
- Manually invoking every internal specialist agent during a normal delivery — the orchestrator decides which agents and checks are needed.
- Accepting a Critical/High review finding without actually addressing it, or bypassing failed verification to force a PR.
- Starting a second delivery when resumable workflow state already exists for the same goal.
- Editing DeliveryIQ's own plugin rules to accommodate one repository's convention — that belongs in `.claude/rules/`.
- Treating pipeline success as proof that acceptance criteria are satisfied — [`verify`](/commands/verify)'s runtime evidence is the actual proof.

## Next

[Daily workflow](/usage/daily-workflow) for the everyday loop, or [Starting new work](/usage/starting-new-work) for how a single ticket goes from assignment to `READY`.
