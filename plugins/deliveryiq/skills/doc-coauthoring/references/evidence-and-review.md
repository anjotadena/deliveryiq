# Evidence and review

## Claim status

Every statement about what the system does carries one status. In client documents use the reader-facing label; in internal documents also cite the evidence.

| Status | Means | Evidence required | Reader-facing label |
|---|---|---|---|
| Implemented and verified | Code exists and a test, contract check or runtime check exercised it | Source path plus test or check | Available |
| Implemented | Code exists; not exercised in this session | Source path | Available (or omit the label internally) |
| Partial | Some paths or roles are implemented | Source paths and what is missing | Limited |
| Planned | Accepted work not yet in code (issue, roadmap, ADR) | Link to the plan | Planned |
| Proposed | Recommended in this document; nobody has accepted it | None; say who must decide | Proposed |
| Missing | Expected by the audience but absent | The search that found nothing | Not available |
| Unknown | Cannot be established from the repository | What was checked | To be confirmed |

A domain expert's opinion is a *recommendation*, not verified behavior and not stakeholder approval. A legal or regulatory statement needs an authoritative source the user supplies; otherwise mark it "to be confirmed" and raise it as an open question.

## Where evidence comes from

Prefer, in order: contract files (OpenAPI, schema, protobuf, migrations); source code and configuration; tests; CI and deployment definitions; accepted ADRs and existing docs; Git history (for when and why). Read the smallest slice that settles the claim. Keep a short evidence list as you go and pass it to reviewers, so nobody re-reads the same files.

## Reviewers

`doc-intel.mjs classify` names the capability for each reviewer and resolves it to an agent: the one the repository pins in `.claude/deliveryiq.json` (`capabilities.<capability>.agent`), else an existing project or user agent, else a DeliveryIQ agent, else a temporary consultation. Skills are never reviewers: a skill is a whole workflow, not a bounded, findings-only assignment.

- **business-validation**: a domain expert. Checks business rules, workflows, terminology, edge cases, legal-versus-policy distinctions and unsupported compliance claims. Read-only.
- **architecture-analysis**: technical accuracy. Checks claims against code and contracts, missing components, wrong flows.
- **security-review**: what the document discloses (secrets, internal hosts, personal data, exploitable detail in a public document) and whether security claims match the controls in code.

Each reviewer gets: the draft (or only the sections in its scope), the evidence list, its single responsibility, and this output shape: a list of findings, each with location, problem, evidence, severity (blocking / should-fix / optional) and a suggested fix. No rewrites, no style opinions outside the brief. Run independent reviewers in parallel.

## Cycles and stopping

- One cycle means: reviewers report, the author resolves once.
- A second cycle (high and critical only) covers only changed sections and unresolved blocking findings.
- A further cycle needs a written reason naming the unresolved material risk; otherwise stop.
- A resolved finding is not re-reviewed without new evidence.
- Stop when the acceptance criteria hold: the audience can use the document, every capability claim has a status and evidence, `doc-intel.mjs check` has no errors, and no blocking finding remains.

## Sensitive content

Never write credentials, tokens, connection strings with secrets, production customer data, personal data, employee records or confidential financial figures into a document. Describe where a secret is stored, not its value. Keep internal hostnames, network layout and security weaknesses out of external documents. Do not publish confidential documentation outside the repository on your own.
