---
sidebar_position: 5
title: Domain intelligence
description: How DeliveryIQ discovers a repository's business domains, reuses or provisions read-only experts, and consults them only when a task changes business behavior.
---

# Domain intelligence

DeliveryIQ ships no HR, finance, healthcare or retail experts. It works out which business domains a repository has, which experts the repository already has, and which expertise a task actually needs. DeliveryIQ owns that method. The repository owns its domains, experts, terminology, rules and decisions.

You don't run anything by hand before a delivery. `/deliveryiq:deliver` runs domain consultation inside its `challenge` stage, `/deliveryiq:sync --report` reports coverage, `/deliveryiq:sync` provisions or retires experts within your grant, and `/deliveryiq:status` shows the current state.

```mermaid
flowchart LR
    D[Discover<br/>domain-intel discover] --> E[Assess<br/>domain-intel assess]
    E --> R[Resolve a provider<br/>project, plugin or consult]
    R --> A[Activate<br/>domain-intel route + brief]
    A --> V{Verdict with<br/>cited evidence}
    V -->|PASS / PASS_WITH_ASSUMPTIONS| L[Learn<br/>accepted rules in docs/domains]
    V -->|BLOCKED| H([Delivery halts])
    L -.->|you accept, docs change,<br/>next run rediscovers| D
```

Only confirmed domains are consulted or get an expert. Each expert is read-only and gets one consultation per task, at most one resolution round and at most one revalidation. The dashed edge is human-gated: an expert's recommendation is not a stakeholder decision until someone accepts it.

## 1. Discover

A candidate domain is a word the repository uses repeatedly. For each candidate DeliveryIQ records which independent kinds of evidence it has: directories, code file names, contracts (schema, migrations, API definitions), tests, and documentation headings.

| Confidence | Requires | Effect |
|---|---|---|
| confirmed | documentation **and** at least two other kinds | can be consulted and get an expert |
| probable | two kinds, or no documentation | reported as INVESTIGATE; context only |
| weak | one kind, for example a folder name | INVESTIGATE |

Documentation is required for "confirmed" because code, tests and folders name technical concepts as readily as business ones. On DeliveryIQ's own repository (a developer tool), nine of ten candidates are INVESTIGATE.

Each domain also records the distinctive vocabulary its files use, for example `payslip` for a payroll module. That lets a task about "posting to the journal" reach the ledger domain.

## 2. Assess

```text
node plugins/deliveryiq/scripts/domain-intel.mjs assess
```

| Action | Meaning |
|---|---|
| REUSE | one read-only agent already describes the domain, or `.claude/deliveryiq.json` maps it (`domains.experts`) |
| ENHANCE | the covering agent can edit or run commands, is too vaguely described to route to, or spans 3+ domains |
| CONSOLIDATE | two or more agents cover the same domain |
| TEMPORARY | confirmed, no expert, not recurring: a one-off read-only consultation when needed |
| CREATE | confirmed, no expert, needed by 3 distinct tasks (`domains.provisionAfter`) |
| DEPRECATE | a DeliveryIQ-managed expert whose domain is no longer confirmed |
| SKIP | listed in `domains.ignore` |
| INVESTIGATE | evidence too thin |

An agent is matched on what its description says it does, never on its file name.

## 3. Route a task

```text
node plugins/deliveryiq/scripts/domain-intel.mjs brief --task "Post each payroll run to the journal" --paths src/ledger/Posting.cs
```

A domain is consulted only when it is confirmed, and the task either changes business behavior (rules, calculations, eligibility, approvals, workflows, postings, balances, limits, rates and similar) or touches a high-risk area for non-technical reasons. Other changes in a domain's code get no expert. Instead the brief lists that domain's documentation as context to read. That covers:
- refactoring, pagination, logging and performance work;
- security fixes, which get the security reviewer instead;
- documentation and styling changes.

For each consulted domain the brief gives:
- the provider: the repository's existing expert, or the built-in general-purpose agent as a temporary read-only consultant;
- only that domain's knowledge files and evidence paths;
- the other affected domains, named as dependencies not to analyze;
- the challenge questions and the output contract.

The bounds:
- one consultation per domain, run in parallel;
- one resolution round, only if the experts disagree on a material point;
- one revalidation, only after a material change.

| Task (ERP-style fixture) | Before | After |
|---|---|---|
| Change the deduction rules for unpaid leave in payroll | leave + payroll | leave + payroll |
| Post each payroll run to the journal | payroll | ledger + payroll |
| Add pagination to the payroll run list | payroll | none |
| Fix SQL injection in the payroll export endpoint | payroll | none (security review) |
| Rename a private helper in the leave module | leave | none |
| Add structured logging to ledger posting | ledger | none |
| Fix the plugin cache eviction rules | plugin | none (not a business domain) |

Across these seven tasks, measured with the previous and current versions on the same fixture, expert consultations fell from 8 to 4, and the cross-domain posting case is now caught.

## 4. Consult and decide

Each expert returns a verdict with only the fields that apply:

| Verdict | Meaning |
|---|---|
| `PASS` | supported by the evidence |
| `PASS_WITH_ASSUMPTIONS` | safe to proceed with the recorded assumptions |
| `BLOCKED` | a material requirement or risk is unresolved |
| `NOT_APPLICABLE` | the task doesn't concern this domain |

The other fields are verified rules with evidence, findings, recommended decisions, assumptions, acceptance criteria, failure scenarios, cross-domain dependencies, configuration, risks, and stakeholder decisions.

A PASS is advice. It is never legal certification or stakeholder approval.

Experts' acceptance criteria and failure scenarios become task-contract criteria before implementation. Experts say what must be protected; engineering chooses the test layer.

The orchestrator settles routine disagreements with the decision hierarchy. It escalates only for:
- unverified legal or regulatory requirements;
- conflicting stakeholder requirements;
- unresolved material financial, security or privacy risk;
- irreversible operations;
- thin evidence for a high-risk decision.

Each consultation is recorded:

```text
node plugins/deliveryiq/scripts/domain-intel.mjs record payroll --task PROJ-42 --verdict PASS
```

A task counts once toward recurrence. Consulting the same domain again for the same task without `--revalidation` is flagged as a duplicate. `status` shows consultation, duplicate and BLOCKED counts per domain.

## 5. Provision, refresh and retire experts

```text
node plugins/deliveryiq/scripts/domain-intel.mjs provision leave
node plugins/deliveryiq/scripts/domain-intel.mjs retire leave
```

`provision` writes `.claude/agents/<domain>-expert.md`, or `<domain>-domain-expert.md` if that name is taken. The file uses Claude Code's native agent format:
- only the `name`, `description` and `tools: Read, Grep, Glob` frontmatter, with no model pinned;
- a short body covering scope, the knowledge files to read, terminology seen in the code, how to challenge, decision authority, escalation and the output format.

It contains no business rules: those stay in your documentation. Provisioning requires:
- a confirmed domain;
- no agent of yours already covering it;
- your local grant allowing `create` (see [Integration modes](/repositories/integration-modes)). A committed `.claude/deliveryiq.json` cannot grant this.

The file is recorded in `.claude/deliveryiq-scaffold.json` as a managed `domain-expert`.

Lifecycle rules:
- **Repeat runs:** re-running `provision` writes nothing when the content is unchanged. A template update needs the `managed` scope.
- **Your edits win:** once you edit the file, it is yours. DeliveryIQ never overwrites or removes it.
- **Retiring:** `retire` removes only an unedited managed expert, and needs the `remove` scope.
- **Re-running init:** `/deliveryiq:init` keeps provisioned experts and doesn't mark them stale.
- **Activation:** Claude Code picks up a new project agent within seconds, with no restart. The exception is a repository added with `--add-dir`, or a session started with `--disable-slash-commands`; restart those, and use a temporary consultation until then.

## Domain knowledge

Agents hold behavior and documents hold knowledge. DeliveryIQ reuses your existing documents, and finds `docs/domains/<domain>.md` (or a `docs/domains/<domain>/` folder) first when one exists. Write those through [`/deliveryiq:doc-coauthoring`](/commands/doc-coauthoring), giving each rule its source and status: law, customer policy, existing behavior, industry practice, or proposed default. An expert's recommendation is not persisted as an approved rule until a stakeholder accepts it.

## Configuration

```json
{
  "domains": {
    "experts": { "payroll": "payroll-specialist" },
    "ignore": ["plugin", "report"],
    "provisionAfter": 3
  }
}
```

## Limits

- **Heuristic evidence:** discovery uses names and headings, never file contents. Word forms aren't merged, so `invoice` and `invoicing` count as different words.
- **Keyword routing:** the business-behavior and technical-change signals are industry-neutral keyword lists. A task phrased without them falls back to the risk tier.
- **Prompt-level behavior:** whether experts follow the output contract, and whether the orchestrator respects the bounds, is instruction-level. The scripts record and flag duplicates, but don't enforce the bounds.
- **Measurement:** the before/after numbers above come from one fixture and one task set.
