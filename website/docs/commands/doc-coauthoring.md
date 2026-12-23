---
sidebar_position: 38
title: /deliveryiq:doc-coauthoring
description: Create, audit or update documentation from repository evidence, with review depth scaled to documentation risk.
---

# `/deliveryiq:doc-coauthoring`

## Purpose

Writes documentation that a named reader can trust: product overviews for clients, module guides, PRDs, architecture, API references, developer onboarding, runbooks, SOPs and release notes. Every claim about the system comes from the repository and carries a status (available, limited, planned, proposed, to be confirmed). Review effort follows the risk of the document: a typo fix gets no reviewer, while a disaster-recovery plan gets independent and security review and needs your approval for regulatory claims.

It is one skill with several modes. There is no separate agent or command per document type.

## Syntax

```text
/deliveryiq:doc-coauthoring [audit|update|product|architecture|onboarding] <what to document, for whom>
```

The leading mode word is optional; plain language works:

```text
/deliveryiq:doc-coauthoring Create comprehensive product documentation for this repository.
/deliveryiq:doc-coauthoring Document the HRIS and Payroll modules for our clients.
/deliveryiq:doc-coauthoring architecture Technical architecture for developer onboarding.
/deliveryiq:doc-coauthoring audit Find inaccurate or missing documentation.
/deliveryiq:doc-coauthoring update Bring the API reference in line with the current endpoints.
/deliveryiq:doc-coauthoring Generate a PRD for the proposed borrowing module.
```

The orchestrator also calls it from [`/deliveryiq:deliver`](/commands/deliver) when a change needs documentation (see below).

## What happens

1. **Discover.** `doc-intel.mjs classify` sizes the request. It works out the operation (create, audit, update, consolidate, refactor, validate), the document type, the audience and whether the document goes outside the team. It sets the risk tier and review budget, finds the business domains in scope, lists existing documents to reuse, and names the reviewers. Reviewers are resolved like any [capability](/repositories/integration-modes): the repository's own agents and skills come before DeliveryIQ's. Only the modules and documents in scope are read.
2. **Plan** (skipped for low risk). The skill picks a structure suited to the document type and audience, lists the evidence each section needs, and decides whether to update an existing document or create a new one. It prefers updating.
3. **Draft.** The skill writes from evidence. Technical claims cite source paths in internal documents. Client-facing documents leave out implementation detail but keep status labels visible, so a reader can tell what is available from what is planned. Examples use synthetic data.
4. **Challenge and refine.** The reviewers named in the plan check the draft within the budget. Independent reviewers run in parallel, each with one responsibility, and return findings rather than rewrites. A resolved finding is not reviewed again unless there is new evidence.
5. **Reader validation** (medium risk and above, when the reader is not a peer of the author). The skill reads the draft as the intended reader. Could a client tell what the product does? Could an operator carry out the procedure?
6. **Publish.** `doc-intel.mjs check` must pass on every touched document. Then the repository's own docs build or link check runs, if it has one. Indexes and cross-references are updated, and the summary lists claims by status, assumptions and open questions.

| Risk | Typical documents | Reviewers | Cycles |
|---|---|---|---|
| low | typo, formatting, broken link, simple release note | none | 0 |
| medium | feature guide, API reference, onboarding, PRD | one targeted (domain, business or technical) | 1 |
| high | architecture, payroll/financial rules, tenant isolation, client-facing docs on those | domain and/or technical, in parallel | ≤ 2 |
| critical | regulatory compliance, security procedures, incident response, disaster recovery | independent plus security; your approval for regulatory, legal and security-procedure claims | ≤ 2, then escalate |

Domain experts are never hard-coded. Domains come from the repository's own module names and documents. An existing project agent that covers a domain is reused. If none exists, the expert is a temporary read-only brief. Persistent experts are only recommended when several tasks have needed the domain, and are never created for one document.

## Inside `/deliveryiq:deliver`

At the end of `implement`, `doc-intel.mjs impact` looks at the diff. Documentation is needed when one of these surfaces changed:
- a public API or contract;
- the database;
- configuration;
- deployment;
- security;
- the CLI;
- something user-facing.

It is also needed when an existing document cites a changed file. Internal refactors, tests, styles, lockfiles and documentation-only diffs need nothing. When documentation is needed, this skill runs in update mode, scoped to the candidate documents. The documentation then sits in the same diff that tests and reviewers already examine, so it never adds a review loop of its own.

## Scripts

```text
node plugins/deliveryiq/scripts/doc-intel.mjs classify --request "<text>"
node plugins/deliveryiq/scripts/doc-intel.mjs impact [--base main | --paths a,b]
node plugins/deliveryiq/scripts/doc-intel.mjs check <file...>
node plugins/deliveryiq/scripts/doc-intel.mjs docs
```

`check` exits 1 on errors. These count as errors:
- a relative link that does not resolve;
- an unclosed code fence;
- an empty or untyped Mermaid diagram;
- a credential-shaped value. The value is never repeated in the report.

These count as warnings:
- site-absolute links, which are left to the site build;
- cited source paths that do not exist;
- lines that name a credential without a value;
- personal email addresses (`example.com` is accepted);
- leftover drafting markers.

## Agents used

Only the reviewers the plan names:
- `business-validation` (domain expert);
- `architecture-analysis` (technical accuracy);
- `security-review`.

Low-risk documents use none. Reviewers are always agents, never workflow skills. They are resolved in this order:
1. an agent pinned in the adapter;
2. a project or user agent;
3. a DeliveryIQ agent;
4. a temporary consultation.

To choose your own reviewer, pin it in [`.claude/deliveryiq.json`](/configuration/deliveryiq-json):

```json
{
  "capabilities": {
    "business-validation": { "agent": "payroll-expert" },
    "architecture-analysis": { "agent": "platform-architect" }
  }
}
```

## Files modified

Documentation files and their indexes in the working tree only. It never commits, pushes, opens PRs or publishes anywhere outside the repository on its own, and it never writes credentials, personal data or production data into a document.

## Limits

Classification and impact detection are keyword and path heuristics. They are a starting point the skill may override with evidence, and it says when it does. `check` does not fetch remote links and does not render diagrams. Whether a model follows the review budget and claim-status rules is instruction-level and is not measured by a test.

## Related commands

[`/deliveryiq:deliver`](/commands/deliver) calls this skill when a change needs documentation. [`/deliveryiq:review`](/commands/review) reviews code diffs. [`/deliveryiq:sync --report`](/commands/sync) audits Claude Code configuration, not documentation.
