---
name: verify
description: Independently verify implemented behavior against acceptance criteria in the running application or executable environment, producing an evidence matrix rather than relying only on tests.
argument-hint: "<acceptance-criteria|issue>"
model: sonnet
effort: high
---

# Verify observable behavior

Verify `$ARGUMENTS` independently from implementation, only for acceptance criteria marked `runtime: true` (behavior that only the running application can show). When no criterion is `runtime` and `verification-registry.mjs gate --stage per-head` passes, the delivery skips this node (`graph-state.mjs skip verify --reason`).

1. Read the runtime criteria, the [evidence contract](../../references/evidence-contract.md), the [context manifest](../../references/context-manifest.md) when present, and the [repository adapter](../../references/repository-adapter.md). Resolve the `verify` route and delegate to its project agent, or `deliveryiq:verification-engineer`, with the runtime criteria only.
2. Launch from the existing build when the registry's build evidence is fresh; build again only when it is stale or missing, through the [heavy-job lock](../../references/heavy-jobs.md).
3. Exercise each runtime criterion through its real boundary (browser, API, CLI, worker, device, desktop process, database or integration harness): happy path, failure path, permissions, persistence and user-visible states proportional to risk.
4. Capture reproducible evidence: commands, inputs, output or status, screenshot or artifact paths, timestamps and environment limitations. Do not modify production code or declare success from unit tests alone.
5. A stale, failing or unavailable required check in `gate --stage per-head` means the criterion is not verified, whatever the runtime session showed.

Return an acceptance matrix with `PASS`, `FAIL` or `BLOCKED` per runtime criterion, one `acceptance` evidence summary, and stable failure signatures.
