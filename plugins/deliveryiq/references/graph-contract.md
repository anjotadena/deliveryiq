# DeliveryIQ graph contract

## Contents

- Control model
- Node contracts
- Typed edges and recovery
- State commands
- Context manifest
- Convergence and termination
- Traceability
- Parallelism and delegation

## Control model

Use a deterministic delivery graph around Claude's ordinary gather-act-verify loop:

`intake -> analyze -> challenge -> plan -> approve -> implement -> test -> verify -> review -> submit-pr -> monitor-pipeline -> resolve-review-comments -> update-work-item -> done`

The graph owns routing, attempt budgets, approvals, and evidence. Claude reasons and uses tools inside one node at a time. A narrative claim never changes graph state.

State lives at `.claude/deliveryiq/state.json`. An append-only audit ledger lives at `.claude/deliveryiq/events.jsonl`. Update both only through `scripts/graph-state.mjs`. These files may be gitignored if the team does not want local workflow data committed; never store secrets or sensitive issue content in them.

## Task contract and lifecycle stages

An executable [task contract](task-contract.md) is created at `intake`. It maps the Explore → Plan → Review plan → Implement → Verify → Review diff → Deliver stages onto the nodes below (Explore = `intake`, `analyze`; Plan = `challenge`, `plan`; Review plan = `plan-review` evidence then `approve`; Verify = `test`, `verify`; Review diff = `review`; Deliver = `submit-pr` onward) and selects the profile from risk. With an active contract: `approve --auto` is available only when the tier or a standing authorization allows it and a plan review is recorded; `complete test|verify|review pass` is refused unless the per-head gate allows it, and `complete submit-pr pass` and contract completion unless the final gate allows it (`verification-registry.mjs gate --stage per-head|final`; a stage only reads recorded results, it never re-runs a check). Without a contract nothing in this file changes.

`graph-state.mjs skip <node> --reason "..."` is allowed only for:

| Node | When |
| --- | --- |
| `challenge` | lightweight (Fast) path |
| `verify` | no acceptance criterion is `runtime: true` and the per-head gate passes |
| `monitor-pipeline` | the repository has no CI configuration, or adapter `ci.monitor` is `"off"` |

## Node contracts

| Node | Exit evidence | Attempts | Write policy |
| --- | --- | ---: | --- |
| `intake` | `task`: normalized task, criteria, constraints, source | 2 | GitHub writes require confirmation |
| `analyze` | `repository`, `baseline`: stack/map and command results | 2 | Read-only |
| `challenge` | `requirements`: readiness and resolved decisions | 2 | Read-only |
| `plan` | `plan`: approved-ready change/test/rollback DAG | 2 | Read-only |
| `approve` | `approval`: human identity and decision | 1 | State only |
| `implement` | `change`: diff/commit and self-review | 3 | Approved scope only |
| `test` | `unit-test`, `integration-test`: commands and results | 3 | Tests/fixtures only for test agent |
| `verify` | `acceptance`: criteria-to-runtime evidence | 2 | Read-only except ephemeral test data |
| `review` | `code-review`, `security-review`: independent verdicts | 2 (3 in Critical) | Read-only |
| `submit-pr` | `pull-request`: URL, SHA, base/head, checks | 2 | Confirmed commit/push/PR only |
| `monitor-pipeline` | `pipeline`: CI run reference and conclusion per required check | 3 | Read-only polling, at most `ci.monitorTimeoutMinutes` (30), then `pause` |
| `resolve-review-comments` | `review-comments`: each comment triaged and addressed or replied to | 3 | Confirmed replies only; code fixes loop back through `implement` |
| `update-work-item` | `work-item-update`: verified provider state after write | 2 | Confirmed provider write only |

Record a required category as non-applicable only with evidence explaining why and which alternative verification covers the risk. `resolve-review-comments` may record `info` when a fresh read finds no outstanding comments.

## Typed edges and recovery

- `pass`: advance to the next node only when required evidence exists and its latest result is not failing.
- `fail-retryable`: use a new hypothesis. Failures from test/verify/review/monitor-pipeline/resolve-review-comments route back to implement. The back-edge resets the nodes from the destination through the failing node to pending; their evidence is kept for the record but marked invalidated, and never counts again. Attempt budgets are per loop: a node that had passed starts its new loop with a fresh budget, while the failing node keeps its count, so one review fix, one CI fix and one comment fix do not exhaust `test` or `verify`, but a review that keeps failing still does. A lifetime limit (3 × the node's attempts, per reset) stops loops that never converge. Evidence records the code fingerprint; evidence recorded on different code does not satisfy `test`, `verify`, `review` or `submit-pr`. A localized failure (one check, one finding) goes back as a bounded correction with targeted re-verification of the checks the fix affects, never a full pipeline restart. Other nodes retry locally.
- `fail-replan`: route to plan because repository facts or constraints invalidated the approved design.
- `blocked` or `needs-human`: pause without consuming retries until the blocker is resolved.
- `policy-denied`: pause; choose a safer design or request authorized human action. Never weaken policy.
- `security-escalation`: pause at security review and require a remediation decision.
- `abort`: terminate without claiming success.

Use a stable failure signature derived from normalized error type, failing test/check, and relevant component. If the same signature recurs with no meaningful state change, stop retrying: delegate to `deliveryiq:failure-analyst` once (only on a repeated signature, never on a first failure), then follow its recommended edge or ask for human direction. Retries are bounded by the node attempts above and the profile budgets in [adaptive delivery](adaptive-delivery.md#profiles-and-budgets).

When a node has used all its attempts, or has reached its lifetime limit, the workflow is `blocked`. `graph-state.mjs resume --reset-attempts <node> --reason "<what changed>"` resets that node's attempts and raises its lifetime limit by one more 3 × its attempts; the lifetime count is kept, and a node can be reset at most 2 times.

## State commands

Run from the repository root:

```bash
node "<plugin>/scripts/graph-state.mjs" init --goal "..." --source "owner/repo#123"
node "<plugin>/scripts/graph-state.mjs" enter analyze
node "<plugin>/scripts/graph-state.mjs" evidence analyze --kind repository --summary "..." --result pass --path "..."
node "<plugin>/scripts/graph-state.mjs" complete analyze pass
node "<plugin>/scripts/graph-state.mjs" complete test fail-retryable --signature "tests:OrderService:expected-403"
node "<plugin>/scripts/graph-state.mjs" step intake --evidence "task=normalized task, criteria, source"   # enter + evidence + complete
node "<plugin>/scripts/graph-state.mjs" approve --by "user" --summary "Approved plan revision 2"
node "<plugin>/scripts/graph-state.mjs" pause --reason "Waiting for API contract decision"
node "<plugin>/scripts/graph-state.mjs" resume [--reset-attempts implement --reason "new hypothesis: ..."]
node "<plugin>/scripts/graph-state.mjs" skip verify --reason "no runtime criterion; per-head gate passed"
node "<plugin>/scripts/graph-state.mjs" status --compact
node "<plugin>/scripts/graph-state.mjs" validate
```

A change prints a one-line receipt (status, current node, the changed node's status, attempts and evidence count); add `--full` for the whole state, or run `status`.

Quote user-provided text as data; never interpolate it into a shell command without safe argument handling.

## Context manifest

See [context manifest](context-manifest.md).

## Convergence and termination

Do not treat “the model stopped calling tools” as success. Finish only when:

- every node passed its evidence contract;
- every acceptance criterion links to current passing evidence;
- required build/static/unit/integration/runtime checks pass;
- no unresolved Critical/High review or security finding remains;
- approval and pull-request identifiers exist;
- the current diff matches the evidence revision;
- required CI checks conclude successfully and outstanding PR review comments are addressed or replied to;
- the source work item (when a provider is configured) reflects the final state.

## Traceability

Where a spec exists (see [specs](specs.md)), evidence should stay linkable back to it: `work item -> requirement/use case -> acceptance criteria -> change evidence -> tests -> pull request`. Use the identifiers already present in the task and spec (`FR-###`, `UC-###`, issue/work-item number) inside evidence summaries and the PR body instead of inventing new tracking fields. Do not add traceability comments to source code merely to satisfy this; the evidence ledger and PR body are the record.
## Parallelism and delegation

Parallelize only independent read-only discovery, tests with isolated data, or independent reviews. Serialize changes sharing files, schemas, migrations, APIs, generated output, or configuration.

When a delivery holds several tasks, one graph run covers one batch, and its tasks are the work of `implement` (see [batch delivery](batch-delivery.md)). Tests, verification, review and submission then run once per batch.

For parallel writers, require separate Git worktrees/branches, explicit file/interface ownership, an integration order, and a final combined test run. Subagents receive isolated contexts: every delegation must contain the approved criteria, repository facts, exact assignment, constraints, and output contract. Only summaries and evidence references return to the parent.
