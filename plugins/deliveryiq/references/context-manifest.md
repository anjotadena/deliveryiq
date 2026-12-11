# Context manifest

When `analyze` passes, write the bounded facts later nodes need to `.claude/deliveryiq/context-manifest.json` (schema: [`context-manifest.schema.json`](../schemas/context-manifest.schema.json)) and reference its path from the `repository` evidence entry. It holds only facts already gathered during `analyze`: the task/source reference, applicable `.claude/rules/*.md` and repository instructions, applicable spec files, representative implementation and test files, and affected paths.

`challenge`, `plan`, `implement`, `test`, `verify` and `review`, and the agents they brief, read the manifest first instead of re-scanning the repository. Expand beyond it only when it does not cover what the node needs or looks stale against the current diff.

A manifest is **fresh** when it exists for the current task and none of its affected paths changed since it was written. A fresh manifest makes a new `analyze` delegation unnecessary. It is workflow state under the gitignorable `.claude/deliveryiq/`, never committed, and is superseded by the next `analyze` pass.
