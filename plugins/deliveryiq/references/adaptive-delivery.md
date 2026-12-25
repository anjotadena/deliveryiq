# Adaptive delivery

How DeliveryIQ fits the delivery to the repository and the task. Each rule says what enforces it: **script** (deterministic, tested) or **instruction** (followed by the model, not mechanically enforced).

## Understand the repository once, refresh what changed

`repo-profile.mjs refresh` keeps a small gitignored profile (`<state>/profile.json`): stack and commands, configuration audit summary, top business domains. Each section stores a fingerprint of exactly its input files (manifests and CI definitions; Claude configuration; top-level structure and document headings). A refresh recomputes only sections whose inputs changed. Routine deliveries read the profile and inspect only the modules a task touches. Run a full analysis only for onboarding, a major architecture or configuration change, a new domain, or an explicit audit. **script**

## Ask for capabilities, not agent names

`claude-config.mjs resolve <capability>` returns the provider that will serve it, in this order: explicitly configured (adapter `capabilities`, or `routing` for a stage), an existing project or user agent or skill, a DeliveryIQ agent or skill, a temporary specialist consultation, and only for recurring need a persistent specialist. A provider qualifies by what its description says it does (a matching name alone never qualifies), its tools must allow the work, and a skill with `disable-model-invocation` cannot be called by the orchestrator. Do not create an agent because a name differs; do not invoke one because a file name matches. **script**

## Size the workflow to the task

`domain-intel.mjs route --task "<outcome>" --paths <likely files>` returns the smallest capability set, risk tier, validation scope and relevant domains. Documentation-only and style-only changes carry no domain consultation and no review agents; a small low-risk fix needs implementation and a regression guard; a high-risk change adds requirements analysis, independent review, security review when security-sensitive, and domain validation when a domain it touches is involved. The graph's nodes and gates are unchanged: a node whose work the route does not need is done inline by the main session rather than delegated, and a gate that cannot apply is recorded with explicit `info` evidence or a waived criterion with a stated reason. Nothing skips testing for behavior changes, the destructive-command guard, security review of a security-relevant diff, or evidence. **script** for the plan; **instruction** for acting on it.

## Profiles and budgets

The contract's `risk.profile` (`fast`, `standard`, `critical`; see [task contract](task-contract.md#risk-profiles-and-paths)) sets what a delivery runs and how long it may try. Risk comes from paths, sensitive symbols and data shape, and `task-contract.mjs reassess` upgrades it from the diff. Agent counts are targets, never permission to skip a mandatory control.

| Budget (default) | Fast | Standard | Critical |
| --- | --- | --- | --- |
| Build/test fix loops | 1 | 2 | 3 |
| Review cycles after the first review (`review` node attempts − 1, script-enforced) | 1 | 1 | 2 |
| Builder `PARTIAL` continuations | 2 | 2 | 2 |
| Elapsed time | 45 min | 3 h | 8 h |
| Escalation | budget exceeded | budget exceeded | budget exceeded, or the second identical failure signature |

Node attempts (graph contract), batch retries (`batch.maxTaskRetries`, 2) and project-completion worker starts (3) are separate, script-enforced limits. Waiting for the user is not counted against elapsed time.

**Budget exceeded:**

1. Record the reason (`graph-state.mjs pause --reason` or the contract's `unresolved`).
2. Check progress: compare the failure signature and the set of failing checks with the previous attempt.
3. Keep the commits and every evidence result that is still fresh.
4. Retry only the affected node, with a new hypothesis, and only if progress was made.
5. Otherwise escalate to the user with the blocker and a recommended decision. Mandatory checks are never skipped to stay within budget. **instruction**, backed by the script limits above.

## Bounded collaboration

One initial consultation per needed capability, run in parallel when independent. At most one resolution round, only if consultants disagree on a material point. At most one revalidation, only if the plan changed materially. A further round needs a written, unresolved risk. Consultants do not delegate further. Unanimity is not required: decide by this hierarchy and record the assumption.

1. Verified legal and regulatory requirements. 2. Authorized stakeholder requirements. 3. Approved business and organizational policy. 4. Existing architecture and documented product behavior. 5. Established engineering practice. 6. Safe, configurable defaults.

Escalate to the user only for: unresolved material business requirements, compliance that needs authoritative verification, significant unresolved security or financial risk, unavailable permission, an irreversible or destructive operation, or stakeholder requirements that conflict. A domain expert's output is a recommendation, never stakeholder approval. **instruction**

## One coordinator

When the repository has its own full-delivery orchestrator, `claude-config.mjs audit` reports `multiple-orchestrators`. Who owns what (orchestrator, reviewers, models, merge policy, test commands, locks, hooks) is in [execution ownership](execution-ownership.md). **script** detects; **instruction** follows.

## Integration modes and who may authorize changes

| Mode | May do |
| --- | --- |
| `integrate` (default) | Read, reuse, report. Writes nothing in the repository's configuration. |
| `enhance` | Create files (for example a justified domain expert) and update DeliveryIQ-generated artifacts the user has not edited. |
| `optimize` | Also change user-owned configuration and remove it, within the granted scopes. |

Scopes: `create`, `managed`, `user-owned`, `remove`. The repository's `integration.mode` is only a ceiling and can only lower what is allowed. The user's grant lives in gitignored local state and is honored only while Git ignores it and it names this repository. Effective mode is the lower of the two. Permission policy, credentials, personal and managed settings, `.mcp.json` and `CLAUDE.local.md` are never modified in any mode. `claude-config.mjs authorize` answers for one path and action. **script**

## Reuse validation evidence, never stale evidence

`verification-registry.mjs` binds each result to its evidence identity (command, declared env values, input files, dependency manifests and lockfiles, toolchain files); `run --required` re-runs only what is missing or stale and reports the rest as `reused`. The rules are in [task contract](task-contract.md#verification-registry-and-gate). Reviewers evaluate recorded evidence; they do not rerun an equivalent check on an unchanged tree. Required CI checks still run on the pushed commit; local evidence never substitutes for them. **script**

## Documentation, only when a change needs it

`doc-intel.mjs impact` decides from the diff whether documentation must change: a public contract, database, configuration, deployment, security, CLI or user-facing surface moved, or an existing document cites a changed file. Internal refactors, tests, styles, lockfiles and documentation-only diffs need nothing more. When it is needed, `deliver` runs `/deliveryiq:doc-coauthoring` in update mode at the end of `implement`, so the documentation is in the diff that tests and reviewers already examine and never adds a review loop of its own. Standalone requests go straight to the skill; `doc-intel.mjs classify` sizes them (document type, audience, risk tier low/medium/high/critical, review cycles 0/1/2/2, reviewers resolved like any other capability) and `doc-intel.mjs check` blocks broken links, credential-shaped values and broken diagrams. No application test suite runs for documentation. **script** sizes and checks; **instruction** writes and reviews.

## What is not verified

Routing and capability matching are keyword and structure heuristics. They are evidence for a decision, not the decision: confirm a low-confidence finding by reading the files. Whether a model follows the bounded-collaboration and orchestrator rules is not measured by any test here.
