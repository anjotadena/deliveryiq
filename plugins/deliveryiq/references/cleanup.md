# Clean up after a delivery

Worktrees DeliveryIQ created clean themselves up: the next `batch-state.mjs start`, `batch-state.mjs landed` after a merge, and `node "<plugin>/scripts/worktree.mjs" sweep` remove those whose work is proven to be in the target branch, and say why others are kept. Run `sweep` at the end of a delivery and when resuming; never remove a worktree by hand instead.

For anything else the run created (scratch databases, containers, temporary folders, scheduled prompts, background jobs):

1. Note it when it is created, and never clean up while a gate, builder or reviewer is working.
2. Remove without asking only what this run created and you can prove is finished. Copy anything worth keeping out first.
3. Ask before touching the rest: what the run did not create, uncommitted or unmerged work, other projects' containers, any data volume, and any branch. `worktree.mjs audit` classifies worktrees DeliveryIQ does not own.
4. When a hook or permission blocks a removal, do not work around it. Give the user the exact commands.
5. Report what was removed, what was kept and why.
