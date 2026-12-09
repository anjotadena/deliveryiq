# Document types and structures

Pick the structure for the type, then trim it for the audience. Omit sections with no evidence rather than filling them with generic text. If the repository already has a template or a sibling document of the same type, follow that instead.

## Audiences

| Audience | Wants | Leave out |
|---|---|---|
| Clients, end users | What it does for them, how to do a task, limits that affect them | Internal architecture, file paths, infrastructure details, unreleased work presented as available |
| Product and business owners | Scope, workflows, business rules, open decisions, acceptance criteria | Code-level detail |
| Executives | Outcome, status, risks, decisions needed, in one page | Procedure and implementation detail |
| Developers, architects | Structure, contracts, conventions, how to run and change it, with source references | Marketing language |
| QA | Behaviors, rules, edge cases and acceptance criteria to test | Rationale essays |
| Operations | Exact procedure, prerequisites, verification and rollback per step | Design history |
| Security, compliance | Controls as implemented, data flows, evidence; gaps stated plainly | Claims of compliance the repository cannot prove |

## Structures

**Product overview / feature catalog (clients):** purpose and who it is for; modules or features, each with what it does and status; key workflows; integrations; limits and prerequisites; glossary. Status labels stay visible: a client must be able to tell available from planned.

**Module documentation (business audience):** purpose; roles; workflows step by step; business rules (each with evidence or marked "to confirm"); configurable behavior vs fixed behavior; reports and outputs; dependencies on other modules; open questions.

**PRD:** problem and evidence; goals and non-goals; users and scenarios; requirements with acceptance criteria; business rules; dependencies and constraints; risks; open decisions; success measures. Everything is *proposed*; existing behavior it builds on is cited and labelled.

**BRD:** business objective; current process; target process; stakeholders; business rules and policies (legal requirement vs company policy kept separate); reporting; constraints; assumptions.

**SRS:** scope; functional requirements (numbered, testable); interfaces; data; non-functional requirements; constraints; traceability to acceptance criteria.

**Architecture:** context (users, external systems); building blocks and responsibilities; key flows; data and storage; deployment view; cross-cutting concerns (security, tenancy, observability, failure handling); decisions with links to ADRs; known limitations and risks. Diagrams only where they replace paragraphs.

**ADR:** title, status, date; context; decision; alternatives considered; consequences. Never rewrite an accepted ADR's decision: supersede it with a new one.

**API reference:** authentication; conventions (errors, pagination, versioning); each endpoint or operation from the contract file or the code (method, path, parameters, request and response shape, errors, permissions); examples with synthetic data. The contract file wins over prose; note mismatches.

**Database documentation:** entities and relationships from schema or migrations; ownership; important constraints and indexes; retention and personal data; how migrations are run.

**Integration guide:** prerequisites and credentials (where to obtain them, never the values); flow; contract; error handling and retries; testing against a sandbox; support boundary.

**Developer onboarding:** what the system is; prerequisites; setup with the repository's actual commands; project layout; how to run, test and debug; conventions; how to make a first change; where to ask. Every command must come from the repository (scripts, manifests, CI), not from memory.

**Deployment guide / runbook / SOP:** purpose and trigger; prerequisites and access; numbered steps, each with expected result and verification; rollback; escalation contacts by role. An SOP for end users uses the product's own labels and screens.

**Troubleshooting:** symptom, likely cause, check, fix; ordered by frequency when known.

**Incident response / disaster recovery:** scope and severity levels; roles; detection; steps with owners; communication; recovery objectives only when the repository or a stakeholder states them; restoration verification; post-incident review. These are critical risk: never invent objectives, contacts or legal obligations.

**Release notes:** user-visible changes grouped by kind; breaking changes and required actions first; from merged changes, not from plans.

**Documentation set ("comprehensive documentation"):** produce an index page and a small number of documents per audience (for example overview, user guide, developer guide, operations) rather than one very long file; reuse what already exists and link to it.

## Lifecycle operations

- **Audit:** compare each claim with the implementation; report stale, contradictory, missing and unverifiable statements with locations. Change nothing unless asked to update.
- **Update:** change only affected sections; keep valid content, headings and anchors; preserve historical decisions; note what changed when the repository keeps a changelog.
- **Consolidate:** merge duplicates into one canonical document and leave redirects or links where others pointed.
- **Change-driven update:** start from `doc-intel.mjs impact`: its categories say which surface moved, its candidates name documents that cite the changed files.
