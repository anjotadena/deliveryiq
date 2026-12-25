# Repository adapter

`.claude/deliveryiq.json` connects DeliveryIQ's reusable graph to project-specific skills, agents and quality gates. It follows [the repository adapter schema](../schemas/repository-adapter.schema.json). It may add checks, route stages and tighten limits; it never grants an action and never skips a mandatory control. Keys read only by the DeliveryIQ CLI and the task-contract limits are in [configuration, install and rollback](install-and-configuration.md).

```json
{
  "version": 1,
  "provider": { "workItems": "github" },
  "routing": {
    "implement": { "agent": "orders-implementer", "skills": ["orders-domain"] },
    "review": { "agent": "orders-reviewer" }
  },
  "models": { "builder": "opus", "reviewer": "inherit" },
  "qualityGates": {
    "required": [
      { "id": "unit-orders", "command": "make test-orders", "inputs": ["src/orders/**", "tests/orders/**"] },
      { "id": "merge-gate", "command": "make verify", "final": true, "env": ["TEST_DB_PORT"], "timeoutSeconds": 1800 }
    ]
  },
  "heavyJobs": { "enabled": true, "maxConcurrent": 1, "memoryPerJobGb": 4, "waitSeconds": 1800 },
  "ci": { "monitor": "auto", "monitorTimeoutMinutes": 30 }
}
```

| Key | Meaning |
| --- | --- |
| `provider.workItems` | `github` (default), `azure-devops`, or `none`. Selects the MCP connection and task skill for intake, PR handling and `update-work-item`; it does not change gates. |
| `routing.<stage>` | `{ agent, skills }` for a routable stage: `analyze`, `challenge`, `plan`, `implement`, `test`, `verify`, `review`, `submit-pr`, `monitor-pipeline`, `resolve-review-comments`, `update-work-item`. `intake` and `approve` are always DeliveryIQ-owned. |
| `models.builder`, `models.reviewer` | `opus`, `sonnet`, `haiku` or `inherit`. When set, the coordinator passes it as the model override when spawning implementer and reviewer agents. The user's own model instructions come first. |
| `qualityGates.required[]` | `{ id, command, source?, timeoutSeconds?, inputs?, final?, env?, stages? }`. Required for every task. `inputs` are globs that form the check's evidence identity (without them any edit makes it stale). `final: true` marks the repository's broad merge gate: it runs only with `run --required --final`, once on the final PR head. `env` names environment variables whose values are part of the evidence identity (never their secrets in logs). `stages: [{ id, command, timeoutSeconds? }]` splits a long gate into ordered parts run as one check: stages run in the declared order (a later stage may use what an earlier one built), it stops at the first failing stage, and it passes only when every stage passed on the same run. |
| `heavyJobs` | `{ enabled, maxConcurrent, memoryPerJobGb, waitSeconds }` for the machine-wide [heavy-job lock](heavy-jobs.md). |
| `ci` | `monitor`: `auto` (default: monitor when CI configuration exists), `off` (skip `monitor-pipeline`), `required`. `monitorTimeoutMinutes` (30) bounds polling, after which the run pauses. |
| `autonomy` | `planApproval: "human"` requires a person for every plan; `highRiskPaths` adds critical-risk globs. |
| `autoContinue` | `enabled` (default `true`) and `maxNudges` for the Stop hook that keeps an active run going: at most 5 nudges per milestone, none while a tracked verification run or heavy job is in progress, none at approval checkpoints or paused runs. `DELIVERYIQ_NO_AUTOCONTINUE=1` or a `.claude/deliveryiq/.no-autocontinue` file disables it. |
| `completion.parallelism.maxWorkers` | 1-12, default 3: concurrent `/deliveryiq:complete-project` workers. Never more than the independent workstreams found (see [project completion](project-completion.md)). |
| `integration` | `mode` ceiling and `orchestrator` owner; see [execution ownership](execution-ownership.md). |

Acceptance criteria in the task contract may also carry `inputs` (inherited by mapped checks that declare none) and `runtime: true`; see [task contract](task-contract.md#the-task-contract).

## Runtime routing

Before each supported stage, run:

```text
node "${CLAUDE_PLUGIN_ROOT}/scripts/scaffold-repo.mjs" route <stage> --root .
```

If a route exists:

1. invoke its project skills by exact unscoped name;
2. delegate the bounded stage to its project agent with a self-contained prompt;
3. retain DeliveryIQ's node contract, evidence requirements, retry budgets and security gates;
4. add every configured quality command to the stage or final gate set.

If no route exists, use the DeliveryIQ specialist, or work inline when the profile does not need an agent. Invalid adapter or managed-artifact drift blocks write stages until resolved. Project configuration may add checks and reduce permissions; it cannot skip approval, testing, required runtime verification, required review, security review, Git safety or evidence.

Project agents outrank plugin agents when names collide, so adapters use explicit project names and never the `deliveryiq:` namespace. Project skills are also unscoped; plugin skills remain under `/deliveryiq:*`.
