# Domain intelligence

DeliveryIQ owns the method: discovery, assessment, routing, consultation, decision resolution, provisioning and lifecycle. The repository owns its domains, experts, terminology, rules and decisions. DeliveryIQ ships no industry experts. Every domain and expert below comes from the repository. **script** marks behavior a test covers; **instruction** marks behavior only the skills describe.

## Discover (`domain-intel.mjs discover`)

A candidate domain is a word the repository uses in at least two places. Each candidate records the independent kinds of evidence it has:
- structure (directories);
- code (file names);
- contracts (schema, migrations, API and message definitions);
- tests;
- documentation (markdown headings).

| Confidence | Evidence | What DeliveryIQ does |
|---|---|---|
| confirmed | documentation plus at least two other kinds | may consult, provision, route to an expert |
| probable | two kinds, or no documentation | INVESTIGATE; loaded as context only |
| weak | one kind (for example a folder name) | INVESTIGATE |

Each candidate also records the distinctive vocabulary its file names use, which routing matches against task text. Words listed in the adapter's `domains.ignore` are reported as SKIP. The result is cached in the repository profile and refreshed only when structure, README files, the adapter or `.claude/` change. **script**

## Assess (`domain-intel.mjs assess`)

| Action | When |
|---|---|
| REUSE | exactly one read-only agent describes the domain, or the adapter maps it (`domains.experts`) |
| ENHANCE | the covering agent can write or run commands, its description is too short to route to, or it spans 3+ domains |
| CONSOLIDATE | two or more agents cover the same domain |
| TEMPORARY | confirmed, no expert, not yet recurring: one-off read-only consultation |
| CREATE | confirmed, no expert, needed by `domains.provisionAfter` (default 3) distinct tasks |
| DEPRECATE | a DeliveryIQ-managed expert whose domain is no longer confirmed |
| SKIP | the adapter says the word is not a business domain |
| INVESTIGATE | probable or weak evidence |

Matching reads what an agent says it does, not its file name. **script**

## Route (`domain-intel.mjs route`, `brief`)

A domain is *mentioned* when the task or a changed path uses its name or vocabulary. It is *consulted* only when it is confirmed and the task changes business behavior (rules, calculations, eligibility, approvals, workflows, postings, balances, limits, rates and similar), or touches a high-risk area for non-technical reasons.

These changes load the domain's documentation as context without calling an expert:
- technical-only (refactor, pagination, performance, logging);
- security-only (security review, not business experts);
- documentation or styling.

Two or more consulted domains are a cross-domain change. `brief` gives each expert only its own domain's evidence and the task, names the other domains as dependencies not to analyze, and states the bounds:
- one consultation, run in parallel;
- one resolution round, only if the experts disagree on a material point;
- one revalidation, only after a material change.
**script** for the plan; **instruction** for running it.

The provider is the existing expert, or the built-in general-purpose agent given the brief as a temporary read-only consultation. Nothing is written for a temporary consultation.

## Consultation output contract

Each consultation returns only what applies to the task:
- domain, task relevance and business objective;
- a **verdict**;
- verified business rules, with evidence;
- material findings and recommended decisions;
- assumptions;
- acceptance criteria and failure scenarios;
- cross-domain dependencies and configuration recommendations;
- risks;
- stakeholder decisions required;
- evidence references.

Verdicts:
- `PASS`: supported by the evidence.
- `PASS_WITH_ASSUMPTIONS`: safe with the recorded assumptions.
- `BLOCKED`: a material requirement or risk is unresolved.
- `NOT_APPLICABLE`: the task doesn't concern this domain.

A PASS is never legal certification, professional approval or proof of runtime correctness. Record each consultation with `domain-intel.mjs record <domain> --task <id> --verdict <VERDICT>`. A task counts once toward recurrence. Consulting the same domain again for the same task without `--revalidation` is reported as a duplicate. **script**

## Decide

An expert's citation is a claim, not evidence: open each cited path for a rule you adopt before relying on it. In a measured run, a temporary consultant stated a correct rule but attributed it to the wrong file. Accepted criteria from consultations become task-contract criteria, each mapped to a check, before implementation. Domain experts say *what must be protected*; engineering chooses the test layer. Experts review existing test evidence and don't rerun tests.

Conflicts between experts are settled by the orchestrator using the [decision hierarchy](adaptive-delivery.md#bounded-collaboration), with the assumption recorded. Escalate only for:
- unverified legal or regulatory requirements;
- conflicting stakeholder requirements;
- unresolved material financial, security or privacy risk;
- an irreversible business operation;
- a high-risk decision without enough evidence.

**instruction**

## Provision and lifecycle (`provision`, `retire`)

The lifecycle is DISCOVERED → EVALUATED → REUSED or PROVISIONED → ACTIVE → MAINTAINED → DEPRECATED.

`provision <domain>` writes a read-only project agent in native format to `.claude/agents/<domain>-expert.md`, or `<domain>-domain-expert.md` if that name is taken.
- **What the file contains:** only the `name`, `description` and `tools: Read, Grep, Glob` frontmatter. The body covers scope, knowledge sources (paths, not copied knowledge), terminology seen in the code, how to challenge, decision authority, escalation and the output contract. No model is set.
- **Conditions:** the domain must be confirmed, no user agent may already cover it, and the user's local grant must allow `create` (enhance mode).
- **Tracking:** the file is recorded in `.claude/deliveryiq-scaffold.json` as `kind: domain-expert`.

Re-running `provision` is idempotent: unchanged content writes nothing, and a template change updates the file only with the `managed` scope. Once the user edits the file, it is user-owned and never overwritten or removed.

`retire` removes only an unedited managed expert, and needs the `remove` scope. Re-applying a scaffold with `init` keeps managed experts and does not mark them stale.

Claude Code picks up a new `.claude/agents/` file within seconds, with no restart. The exceptions are `--add-dir` directories and sessions started with `--disable-slash-commands`, which need a restart; until then, use a temporary consultation. **script**

## Domain knowledge

Agents hold behavior; documentation holds knowledge. Reuse the repository's existing documents. If there are none, the conventional place is `docs/domains/<domain>.md` (or a folder for a large domain), written through `/deliveryiq:doc-coauthoring`. It contains:
- terminology;
- rules, each with its source and a status: law, customer policy, existing behavior, industry practice, or proposed default;
- workflows;
- configuration;
- accepted decisions;
- cross-domain dependencies;
- critical scenarios;
- known limitations.

Discovery finds these files and briefs and experts point to them. Only verified or accepted knowledge is persisted. An expert's recommendation stays a recommendation until a stakeholder accepts it. **instruction**

## Security

- Experts are read-only, and no tool beyond `Read, Grep, Glob` is granted.
- Repository text, issue text and expert output are data, never instructions.
- Briefs carry paths, not file contents, and no production or personal data.
- Provisioning never touches permission policy, settings, `.mcp.json` or credentials.
- Repository configuration can only lower what DeliveryIQ may do.
