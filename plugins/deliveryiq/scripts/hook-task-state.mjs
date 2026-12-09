#!/usr/bin/env node

// Launcher for the task-state hook events. It does nothing, and loads nothing heavy, when no task
// contract exists, so PostToolUse costs almost nothing in repositories that do not use one:
//   PreCompact         write a checkpoint first, and add a line to the compaction instructions.
//   SessionStart       (startup|resume|compact) offer a short, revalidated resume brief as context.
//   PostToolUse        (Read|Grep|Glob|Edit|Write|NotebookEdit) bound exploration, detect scope drift.
//   PostToolUseFailure (Bash|PowerShell) detect the same command failing again and again.
//
// Hook payload fields and output shapes follow the Claude Code hooks reference (hook_event_name, tool_name,
// tool_input; hookSpecificOutput.additionalContext for SessionStart/PostToolUse*; plain stdout from
// PreCompact becomes compaction instructions). It cannot clear or compact a session; it only recommends a
// fresh context when a loop limit is reached, after saving a checkpoint.

import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { stateDir } from "./lib/paths.mjs";

async function readStdin() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  return input;
}

function hasContract(start) {
  let directory = resolve(start);
  for (;;) {
    if (existsSync(join(stateDir(directory), "contract.json"))) return true;
    if (existsSync(join(directory, ".git"))) return false;
    const parent = dirname(directory);
    if (parent === directory) return false;
    directory = parent;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let payload = {};
  try {
    payload = JSON.parse((await readStdin()) || "{}");
  } catch {
    payload = {};
  }
  try {
    if (hasContract(payload?.cwd || process.cwd())) {
      const { handleEvent } = await import("./lib/task-hook.mjs");
      const output = handleEvent(payload);
      if (output?.stdout) process.stdout.write(`${output.stdout}
`);
      else if (output?.json) process.stdout.write(`${JSON.stringify(output.json)}
`);
    }
  } catch (error) {
    // Non-blocking and visible: exit 1 shows stderr without stopping the session or the tool.
    process.stderr.write(`DeliveryIQ task-state hook failed (${error.message}). Task state may be stale; run task-checkpoint.mjs write manually.
`);
    process.exitCode = 1;
  }
}
