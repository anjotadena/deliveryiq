# Contribution skills reference

Loaded only when one of `contribute`, `repo-audit`, `issue-triage`, `bug-fix`, `implement`, `test`, `review` or `submit-pr --prepare` is selected for a contribution. Skill metadata schema: `deliveryiq-skill: 1` (checked by `scripts/validate-plugin.mjs`).

## Authorization scope

See [authorization scope](authorization-scope.md).

## Remote writes

Before a write, check the remote for an object you already created (reconcile). Record the returned remote ID in the run evidence immediately. After an uncertain response (timeout, 5xx), look the object up before retrying. Claim a task before editing: one writer per task.

## Finding record

Each finding carries: `id` (stable, `F-<n>`), `title`, `category`, `location` (URL or file:line), `commit` (when a repository), `expected`, `observed`, `reproduction`, `evidence` (references), `impact`, `severity` plus rationale, `confidence`, `ownership` (presentation logic, upstream API, source document, unknown), `duplicate-of`, `acceptance` criteria, `status`.

Statuses map to DeliveryIQ graph states:

| Finding status | Meaning | Graph state |
| --- | --- | --- |
| `suspected` | Candidate, evidence not yet assessed (every scanner result starts here) | evidence `finding`, result `info` |
| `reproduced` | Observed through a normal entry point | evidence `reproduction`, result `pass` |
| `fixed-locally` | Patch applied, not yet independently verified | node `implement` passed |
| `verified` | Regression check and review passed | nodes `test` and `review` passed |
| `blocked` | Cannot progress; the blocker is stated | run status `blocked` |

Do not report an unexecuted check as passed. Keep pre-existing failures separate from failures the patch introduced.

## Audit categories (select what is relevant, one skill)

Functionality, data correctness, accessibility, usability, performance, security, dependencies, documentation, reliability. Security tests run only against local fixtures or an explicitly authorized environment; sensitive findings go to the repository's private reporting route.

## Civic and budget data checklist (when present)

- Source document and page, fiscal year, currency, units, budget stage, provenance.
- Measure type: proposal, appropriation, obligation, disbursement or other documented measure.
- Aggregation, rounding, duplicates, filters, sorting, pagination, exports, missing values.
- Freshness; zero versus unknown versus missing versus unavailable.
- Origin of a discrepancy: presentation logic, upstream API or source document.
- Use a bounded sample and state its size and coverage. A mismatch is not evidence of corruption and a small sample is not an accuracy claim.
