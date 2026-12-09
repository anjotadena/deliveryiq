# Adaptive delivery

How DeliveryIQ fits the delivery to the repository and the task. Each rule says what enforces it: **script** (deterministic, tested) or **instruction** (followed by the model, not mechanically enforced).

## Understand the repository once, refresh what changed

`repo-profile.mjs refresh` keeps a small gitignored profile (`<state>/profile.json`): stack and commands, configuration audit summary, top business domains. Each section stores a fingerprint of exactly its input files (manifests and CI definitions; Claude configuration; top-level structure and document headings). A refresh recomputes only sections whose inputs changed. Routine deliveries read the profile and inspect only the modules a task touches. Run a full analysis only for onboarding, a major architecture or configuration change, a new domain, or an explicit audit. **script**

## Ask for capabilities, not agent names

`claude-config.mjs resolve <capability>` returns the provider that will serve it, in this order: explicitly configured (adapter `capabilities`, or `routing` for a stage), an existing project or user agent or skill, a DeliveryIQ agent or skill, a temporary specialist consultation, and only for recurring need a persistent specialist. A provider qualifies by what its description says it does (a matching name alone never qualifies), its tools must allow the work, and a skill with `disable-model-invocation` cannot be called by the orchestrator. Do not create an agent because a name differs; do not invoke one because a file name matches. **script**

## Size the workflow to the task

`domain-intel.mjs route --task "<outcome>" --paths <likely files>` returns the smallest capability set, risk tier, validation scope and relevant domains. Documentation-only and style-only changes carry no domain consultation and no review agents; a small low-risk fix needs implementation and a regression guard; a high-risk change adds requirements analysis, independent review, security review when security-sensitive, and domain validation when a domain it touches is involved. The graph's nodes and gates are unchanged: a node whose work the route does not need is done inline by the main session rather than delegated, and a gate that cannot apply is recorded with explicit `info` evidence or a waived criterion with a stated reason. Nothing skips testing for behavior changes, the destructive-command guard, security review of a security-relevant diff, or evidence. **script** for the plan; **instruction** for acting on it.

## Bounded collaboration

One initial consultation per needed capability, run in parallel when independent. At most one resolution round, only if consultants disagree on a material point. At most one revalidation, only if the plan changed materially. A further round needs a written, unresolved risk. Consultants do not delegate further. Unanimity is not required: decide by this hierarchy and record the assumption.

1. Verified legal and regulatory requirements. 2. Authorized stakeholder requirements. 3. Approved business and organizational policy. 4. Existing architecture and documented product behavior. 5. Established engineering practice. 6. Safe, configurable defaults.

Escalate to the user only for: unresolved material business requirements, compliance that needs authoritative verification, significant unresolved security or financial risk, unavailable permission, an irreversible or destructive operation, or stakeholder requirements that conflict. A domain expert's output is a recommendation, never stakeholder approval. **instruction**

## One coordinator

When the repository has its own full-delivery orchestrator, `claude-config.mjs audit` reports `multiple-orchestrators`. By default DeliveryIQ stays the only coordinator and uses project agents only as providers for individual capabilities. If the adapter sets `integration.orchestrator: "project:<agent>"`, delegate `implement` through `review` to that agent as one bounded assignment and keep the task contract, verification gate, CI and PR in DeliveryIQ. Never run both workflows for one task. **script** detects; **instruction** follows.

## Integration modes and who may authorize changes

| Mode | May do |
| --- | --- |
| `integrate` (default) | Read, reuse, report. Writes nothing in the repository's configuration. |
| `enhance` | Create files (for example a justified domain expert) and update DeliveryIQ-generated artifacts the user has not edited. |
| `optimize` | Also change user-owned configuration and remove it, within the granted scopes. |

Scopes: `create`, `managed`, `user-owned`, `remove`. The repository's `integration.mode` is only a ceiling and can only lower what is allowed. The user's grant lives in gitignored local state and is honored only while Git ignores it and it names this repository. Effective mode is the lower of the two. Permission policy, credentials, personal and managed settings, `.mcp.json` and `CLAUDE.local.md` are never modified in any mode. `claude-config.mjs authorize` answers for one path and action. **script**

## Reuse validation evidence, never stale evidence

`verification-registry.mjs` binds each result to a hash of the code it verified. By default any change invalidates every result. A check may declare `inputs` globs in the adapter (`qualityGates.required[].inputs`); its result then stays valid across edits to other files. Dependency manifests, lockfiles, the adapter and the check's own command always invalidate it, and changing the declared globs invalidates it. Reviewers evaluate recorded evidence; they do not rerun an equivalent check on an unchanged tree. Required CI checks still run on the pushed commit; local evidence never substitutes for them. **script**

## Documentation, only when a change needs it

`doc-intel.mjs impact` decides from the diff whether documentation must change: a public contract, database, configuration, deployment, security, CLI or user-facing surface moved, or an existing document cites a changed file. Internal refactors, tests, styles, lockfiles and documentation-only diffs need nothing more. When it is needed, `deliver` runs `/deliveryiq:doc-coauthoring` in update mode at the end of `implement`, so the documentation is in the diff that tests and reviewers already examine and never adds a review loop of its own. Standalone requests go straight to the skill; `doc-intel.mjs classify` sizes them (document type, audience, risk tier low/medium/high/critical, review cycles 0/1/2/2, reviewers resolved like any other capability) and `doc-intel.mjs check` blocks broken links, credential-shaped values and broken diagrams. No application test suite runs for documentation. **script** sizes and checks; **instruction** writes and reviews.

## What is not verified

Routing and capability matching are keyword and structure heuristics. They are evidence for a decision, not the decision: confirm a low-confidence finding by reading the files. Whether a model follows the bounded-collaboration and orchestrator rules is not measured by any test here.
