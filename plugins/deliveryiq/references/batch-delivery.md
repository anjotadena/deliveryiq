# Batch delivery

How several tasks become few pull requests, with a fresh bounded context per assignment. Read this only when a delivery has more than one task, or when resuming one. One task needs none of it: follow the [graph contract](graph-contract.md) directly.

`B` below is `node "<plugin>/scripts/batch-state.mjs"`; `W` is `node "<plugin>/scripts/worktree.mjs"`.

## Contents

- Model
- Plan
- Deliver one batch
- Parent delivery
- Assignments and handoffs
- Workspaces and disk
- Failure and recovery
- Review and validation
- Budgets and metrics
- Configuration
- What is not enforced

## Model

- **Plan**: every task of the delivery, analyzed together, grouped once.
- **Batch**: tasks that share one branch, one task contract, one graph run, one review, one gate and one pull request. The tasks are the work of that run's `implement` node.
- **Assignment**: one or more tasks done by one fresh agent context, which then ends.
- **Workspace**: one Git worktree per batch, reused by every assignment in turn. A fresh context does not need a fresh worktree.

`batch-state.mjs` owns the plan (`.claude/deliveryiq/batch/`) and makes every decision that needs no judgement. Never edit its files. All state stays in the checkout where the delivery started; scripts run from inside the batch workspace find it by themselves.

## Plan

Analyze the tasks together once (shared architecture, files, contracts, tests), then describe each one. Do not analyze the repository again per task.

```json
{ "goal": "what the delivery achieves",
  "tasks": [{ "id": "142", "title": "...", "description": "...",
    "criteria": ["observable result", { "text": "...", "checks": ["unit"] }],
    "type": "feature|bugfix|chore|docs|refactor", "effort": "small|medium|large",
    "paths": ["src/leave/**"], "domain": "leave", "dependsOn": ["140"], "relatedTo": [],
    "hints": ["src/leave/Policy:approve()"], "constraints": [], "decisions": [], "checks": ["focused test command"],
    "deployTarget": null, "rollback": "easy|hard", "breaking": false, "urgent": false, "isolate": "reason, only if it must ship alone" }] }
```

`paths` are found in the code, not guessed: they decide overlap, parallelism, risk and the context estimate. Put what you learned in `hints` and `decisions`; it saves every agent from finding it again.

`B plan --file - [--mode <mode>] [--scope <domain>] [--base <branch>]` returns the batches with the reason for every split.

| Mode | Grouping |
| --- | --- |
| `adaptive` (default) | The fewest pull requests that are safe. Splits off: urgent work, hard-to-roll-back or breaking changes, high-risk work beside unrelated work, another deploy target, and anything above the review budget. |
| `batch` | One pull request wherever possible; still splits off urgent work and what cannot be reviewed or rolled back together. |
| `single` | One pull request per task. |
| `hotfix` | Every task is urgent: one pull request per fix, together only with what it depends on. |
| `parent` | One parent issue and its sub-issues: exactly one pull request, never split. What would split in `adaptive` is listed as a `concern` (see [parent delivery](#parent-delivery)). |

There is no fixed number of tasks or files. Show the batches and their reasons in the plan that `approve` reviews. When later evidence contradicts the grouping, end the plan with `B abort --reason` and plan the remaining tasks again.

## Deliver one batch

Ask `B next` whenever you are unsure what to do; it answers with one action.

1. `B start <batch>` creates the branch and workspace and writes a contract file. It first removes worktrees whose work has landed.
2. `graph-state.mjs init` with the batch title as goal, then `task-contract.mjs init --file <contractFile>` (add `--auto-pr` only when the user's invocation has it). Work in `intake` to `approve` covers the whole batch once. For a later batch, reuse the recorded analysis and refresh only what earlier batches changed.
3. Agents commit their own tasks. Local commits are routine in `autonomous` and `supervised` mode; in `strict` mode the contract must grant `local-commit` (`--auto-pr` does), otherwise ask the user once for the batch and record the answer: `task-contract.mjs authorize local-commit --source user-message`.
4. In `implement`, repeat `B next`:

| Action | Do |
| --- | --- |
| `run` | For each assignment listed, `B claim <id>`, then launch it (below). Launch several in one message. |
| `wait` | An agent is still working. Do not duplicate its work or poll it: run `delivery-events.mjs wait` in the background and act on the event it prints. |
| `integrate` | `B integrate <id>` for each, in the order given. |
| `resolve-conflict` | One fresh agent resolves it in the workspace named, then `B integrate <id>`. |
| `resolve-partial` | Revert or keep the commits of a task that did not finish, as the answer explains. |
| `batch-blocked` | No task could be completed. Report the reasons. When a cause is gone: `B retry <task> --reason`, then `B start <batch>`. `retry` is bounded by `batch.maxTaskRetries` (2) and keeps the lifetime attempt count. |
| `validate` | Leave `implement`: `test`, `verify`, `review`, `submit-pr`, once for the batch. |
| `start-batch` | The previous batch is delivered; start this one. |
| `done` | Report. |

5. `B review-plan <batch>` says who reviews what. `B pr-body <batch>` drafts the pull request from recorded evidence; complete what it marks as missing and correct it where needed. `commitsWithoutTask` in the `validate` answer lists commits no task recorded (review fixes, documentation); they appear in the pull request as batch-wide commits.
6. After the pull request exists: `B delivered <batch> --pr <url> --head <sha>`. Run it again after every later fix. Once the graph is done, run `task-contract.mjs complete`. After the merge and a `git fetch`: `B landed <batch> [--merged <sha>] [--into <branch>]` (`--into` when the PR merged into a branch other than the plan base). Landing is checked against Git. The workspace is then removed, unless its contract is still open: checks need the code, so complete the contract, then `W sweep`.

A failure found in `test`, `verify`, `review` or CI goes back to `implement` as one bounded fix on the batch branch, not a new batch.

## Parent delivery

One parent issue and every open sub-issue, at any depth, become one delivery: one plan, one batch, one integration branch, one contract, one review, one gate and **one pull request**. Sub-issues are implementation checkpoints, not releases: no child pull requests, and no per-child graph run.

1. **Fetch the hierarchy once**, read-only, with one GraphQL call (bodies, labels and states, three levels; the deepest level asks only for `totalCount`):

   ```
   F='number title state stateReason url body labels(first:10){nodes{name}}'
   gh api graphql -F owner=<owner> -F name=<repo> -F number=<n> -f query="query(\$owner:String!,\$name:String!,\$number:Int!){repository(owner:\$owner,name:\$name){issue(number:\$number){$F repository{nameWithOwner} subIssues(first:50){totalCount nodes{$F subIssues(first:20){totalCount nodes{$F subIssues{totalCount}}}}}}}}"
   ```

   Pipe the output straight into the next step (`... | B tree --file -`); do not write it into `.claude/deliveryiq/` yourself. A GraphQL error, or a repository or issue that cannot be read, makes `tree` fail with a blocker to report; never reconstruct issues from memory. The GitHub MCP or another provider may supply the same tree; any shape with `number`, `title`, `state`, `body` and `subIssues` or `children` works.

   **Azure DevOps** (`provider.workItems: azure-devops`): run `wit_query` `wiql` with a recursive tree query, `SELECT [System.Id] FROM WorkItemLinks WHERE [Source].[System.Id] = <id> AND [System.Links.LinkType] = 'System.LinkTypes.Hierarchy-Forward' MODE (Recursive)`. Then run `wit_work_item` `get_batch` for the ids it returns. Pass `{ "workItemRelations": <the query result>, "workItems": <the batch result> }` to `tree`. It rebuilds the nesting and maps states (Done, Closed, Resolved and Completed are completed; Removed is not planned), tags and the Acceptance Criteria field. Work items become `AB#<id>` references, and the pull request uses `Fixes AB#<id>`, which Azure Boards links.
2. **`B tree --file -`** normalizes it deterministically:
   - closed-completed children become `alreadyCompleted` and are not redone;
   - not-planned, duplicate, blocked and informational issues go to `notIncluded` with the reason;
   - an issue reached twice is kept once, and a reference back to an ancestor is recorded as a cycle and not followed;
   - unchecked task-list items become candidate criteria, and "depends on / blocked by #n" inside the tree becomes `dependsOn`;
   - `needs` lists what you must settle before planning: missing paths, missing criteria, outside dependencies, blocked children, and items that ask for a decision. A decision goes to the user (`needs-human`); never settle it yourself.

   A warning that a level was not fully fetched means page through it (`after:` cursor) or fetch that child's tree, then run `tree` again.
3. **Complete the skeleton** it prints: add `paths` from the code, confirm or write the criteria, and add `hints`, `decisions` and `checks` from one shared analysis. Keep `source` on every task; it drives traceability and the closing references. Do not open GitHub issues for internal tasks.
4. **`B plan --file <plan.json> --mode parent [--branch <name>]`**. The branch defaults to `feature/issue-<n>`; an existing branch of that name is reused, not recreated. `concerns` lists what `adaptive` would have split off: urgent, isolated or hard-to-roll-back children, several deploy targets, and high-risk beside low-risk work. They go to the reviewer and into the plan that `approve` shows. A parent above the review budget is **flagged, never split**: ask the user to accept one large pull request or narrow the parent (`--scope`, or leave children out with a reason). A parent with more criteria than one contract holds (50) is refused for the same reason.
5. Deliver it as one batch (above). Independent children run in parallel worktrees on `task/<n>-<child>` branches when their paths are disjoint, then `integrate` into the parent branch. Only `integrate` writes the parent branch. A dependent child starts only after what it needs has been integrated. Small children run in turn in the parent workspace.
6. Verification has two levels. Each task's agent runs targeted checks and `finish` refuses an unmet criterion. Once integrated, the batch runs `run --required` on the parent branch once, one consolidated review (`review-plan`) and the final gate on the final head. Required remote CI runs once, on the parent pull request.
7. **The pull request.** `B pr-body` writes:
   - `Closes` for each completed child;
   - `Closes` for the parent only when nothing of it is left open, otherwise `Part of`;
   - `Refs` for children that were not finished;
   - a traceability table of issues, status and criteria, including the children completed earlier.

   Before opening a pull request, look for one on the branch (`gh pr list --head <branch> --state all`) and reuse it. `B delivered` refuses a second pull request number for the same batch; pass `--replace` only when the recorded one was closed without merging.
8. **After the merge**, `B landed` lists `closeIssues`. Closing keywords act only on a merge into the default branch. Read each one back and report any still open to the user to close; DeliveryIQ never closes or resolves a work item itself ([GitHub](github-mcp.md), [Azure DevOps](azure-devops-mcp.md)). Never list an issue whose task is not `completed`.

`B status` shows each task's stage, derived from recorded state:

| Stage | Meaning |
| --- | --- |
| `pending` | Waits for a task it depends on. |
| `ready` | Can be claimed. A failed attempt with budget left is `ready` again. |
| `implementing` | An assignment is working on it. Task-level checks run inside the assignment. |
| `verified` | `finish` accepted it (criteria met, checks recorded), in a worktree not yet merged. |
| `integrated` | Its commits are on the parent branch. |
| `delivered` | The parent pull request merged (`landed`), not merely opened. |
| `blocked` / `deferred` | Exhausted, needs requirements, authorization or a dependency, or was left out with a reason. |

Resuming is `/deliveryiq:resume`: the plan, the branch, the recorded pull request and each task's commits are on disk, so completed children are not redone and no second branch or pull request is created.

## Assignments and handoffs

`B claim` returns `execution`, `workspace`, a `brief` file and a ready `prompt`.

- `agent`: start a fresh agent with that `prompt` and nothing else: the routed project agent, or `deliveryiq:implementer`. Follow the user's rules about agent models, then adapter `models.builder`. **Never** pass `isolation: "worktree"`; the workspace already exists.
- `inline`: the work is too small to repay another context. Follow the brief yourself.

Do not paste task details, history or source into the prompt: the brief holds the tasks, criteria, decisions, and results of the tasks they build on.

The agent implements, runs targeted checks, commits per task and records each task with `B finish <task> --file <handoff>`. The script takes commits and changed files from Git, and refuses a `completed` claim with an unmet criterion, a failed check, uncommitted files, a missing commit, or a bug fix without its regression test. Read the one-line result, not the agent's transcript. Full handoffs are in `.claude/deliveryiq/batch/handoffs/` when a detail matters.

## Workspaces and disk

- One worktree per batch, under `.claude/worktrees/` (set `DELIVERYIQ_WORKTREE_ROOT` to move it). A session already in a linked worktree, or `batch.workspace: "checkout"`, works in place.
- A second worktree is opened only when assignments are independent, their paths are known and disjoint, both are worth an agent, and free disk and memory allow it. Otherwise they run in turn. While two run, each is denied edits to the other's paths.
- `W deps <path>` says whether installed dependencies still match the lockfiles; install only when they do not. Package-manager caches are shared as usual. Never share a mutable dependency or build directory between workspaces.
- Below `worktrees.lowFreeGb` nothing runs in parallel. When a new worktree would leave less than `worktrees.minFreeGb`, starting fails with what is needed; nothing is deleted to make room.
- **Cleanup** runs at `start`, after the last `integrate`, at `landed`, and on `W sweep`. It removes a worktree only when DeliveryIQ created it, it is registered, nothing in it is uncommitted or unsaved, no open task contract uses it, its commits are in the target branch (a squash merge counts), and no process uses it. It never forces a removal and never deletes a branch. Everything kept is listed with its reason.
- `W status [--sizes]` shows registered workspaces; `W audit [--folder <dir>] [--sizes]` classifies any worktree, including ones DeliveryIQ does not own, and changes nothing. Remove a worktree DeliveryIQ did not create only when the user approves that worktree.

## Failure and recovery

| What happened | What to do |
| --- | --- |
| Agent crashed, hit a rate limit, or the session closed | `B release <assignment>`. Commits are credited to the task in progress and uncommitted files stay; the next agent continues there before anything else is merged. Not counted as a failed attempt. |
| New session | `/deliveryiq:resume`: `B next`, then `release` what shows as running with no live agent. |
| Task `partial` or `failed` | `next` offers it again with what was tried. Uncommitted leftovers are saved under `refs/deliveryiq/parked/`. If one is reached through a link or junction, the script changes nothing and asks for the link to be removed first. |
| Same failure twice without progress, attempts used up, or the cause is requirements, authorization or a dependency | The task becomes `blocked`; tasks that need it are deferred; the rest continues. |
| A cause is resolved | `B retry <task> --reason "what changed"`, at most `batch.maxTaskRetries` (2) times per task |
| A task must be left out | `B defer <task> --reason`. It stays visible in the pull request and the report. |

Retry only with a changed approach. Interrupt the user only when the answer changes correctness or needs authority they have not given; carry on with independent tasks meanwhile.

## Review and validation

- Per task: targeted checks by the agent ([testing policy](testing.md#prove-a-change-once)). Per batch: `run --required` once on the integrated branch; evidence that is still fresh is reused. The broad final gate runs once per batch head, and only when assignments share modules; otherwise once, on the final PR head. Required CI always runs.
- One consolidated review after integration. `review-plan` gives one pass for a normal batch; for a large one it gives a pass per area plus an integration pass. Add a security pass only when it lists one. Do not add reviewers per task.
- Give each reviewer the exact range and its files, never the builders' conclusions. After fixes, the re-review rules of the `review` skill apply.
- Progress is event-driven: `delivery-events.mjs wait` (in the background) returns on task started, implementation completed, check completed, blocking failure, batch completed or PR delivered. Report on those events; never use a recurring progress poll or cron.

## Budgets and metrics

`softContextTokens` is the size at which an agent is told to stop and hand over; tasks are not packed beyond it. `hardContextTokens` marks an assignment as too large in the plan and flags an agent that exceeded it afterwards.

`B metrics` (and `delivery-metrics.mjs report` for the whole delivery) separates `measured` (durations, agents, retries, check runs, worktree bytes, and tokens read from the local session transcripts), `estimated` (source size divided by four) and `unavailable`. Report it that way. Never present an estimate as a measurement or invent a missing number.

## Configuration

All optional, in `.claude/deliveryiq.json` (defaults shown):

```json
{ "version": 1,
  "batch": { "mode": "adaptive", "workspace": "worktree", "maxParallel": 2, "maxTaskAttempts": 3, "maxTaskRetries": 2, "reviewBudget": 24, "unitBudget": 4,
    "softContextTokens": 80000, "hardContextTokens": 160000, "reviewPartitionLines": 1500 },
  "worktrees": { "minFreeGb": 5, "lowFreeGb": 20, "memoryPerAgentGb": 2, "autoCleanup": true } }
```

Effort points are small 1, medium 3, large 8. Configuration sets limits; it never authorizes a commit, push, pull request or merge.

## What is not enforced

- No hook can read a running agent's context size, so the token budgets are an instruction plus a measurement afterwards.
- Grouping is only as good as the tasks' `paths`, `dependsOn` and `effort`.
- A commit in an interrupted assignment is credited to the first task it had not recorded, because tasks are worked in order.
- Landing is judged from the local clone: without a `git fetch` the workspace is kept.
