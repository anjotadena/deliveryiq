#!/usr/bin/env node

// Launcher for the task-state hook events. It does nothing, and loads nothing heavy, when no task
// contract exists, so PostToolUse costs almost nothing in repositories that do not use one:
//   PreCompact         write a checkpoint first, and add a line to the compaction instructions.
//   SessionStart       (startup|resume|compact) offer a short, revalidated resume brief as context, and warn,
//                      in any repository, when the environment switches a DeliveryIQ guard off.
//   PostToolUse        (Read|Grep|Glob|Edit|Write|NotebookEdit) bound exploration, detect scope drift.
//   PostToolUseFailure (Bash|PowerShell) detect the same command failing again and again.
//
// Hook payload fields and output shapes follow the Claude Code hooks reference (hook_event_name, tool_name,
// tool_input; hookSpecificOutput.additionalContext for SessionStart/PostToolUse*; plain stdout from
// PreCompact becomes compaction instructions). It cannot clear or compact a session; it only recommends a
// fresh context when a loop limit is reached, after saving a checkpoint.

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { guardWarning } from "./lib/guard-state.mjs";
import { stateDir } from "./lib/paths.mjs";
import { readMarker } from "./lib/workspace-marker.mjs";

const started = Date.now();

async function readStdin() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  return input;
}

// The directory holding the task contract for `start`, or null. Inside a DeliveryIQ batch worktree the state
// lives in the checkout that owns it, which the worktree's private marker names.
export function contractRoot(start) {
  let directory = resolve(start);
  for (;;) {
    if (existsSync(join(stateDir(directory), "contract.json"))) return directory;
    if (existsSync(join(directory, ".git"))) {
      const marker = readMarker(directory);
      return marker && existsSync(join(stateDir(marker.stateRoot), "contract.json")) ? marker.stateRoot : null;
    }
    const parent = dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

const EXPLORATION_NODES = new Set(["intake", "analyze", "challenge", "plan"]);

// Cheap pre-filter for the per-tool-call event: most calls have nothing to record, and answering that from two
// small JSON files avoids loading the task modules (several thousand lines) on every Read, Grep, Glob and Edit.
export function worthHandling(payload, root) {
  if (payload?.hook_event_name !== "PostToolUse") return true;
  let contract;
  try {
    contract = JSON.parse(readFileSync(join(stateDir(root), "contract.json"), "utf8"));
  } catch {
    return true; // let the full handler report a damaged contract
  }
  if (contract?.status !== "active") return false;
  const tool = payload.tool_name;
  if (["Edit", "Write", "NotebookEdit", "MultiEdit"].includes(tool)) return Array.isArray(contract.likelyFiles) && contract.likelyFiles.length > 0;
  if (!["Read", "Grep", "Glob"].includes(tool)) return false;
  let graph = null;
  try {
    graph = JSON.parse(readFileSync(join(stateDir(root), "state.json"), "utf8"));
  } catch {
    graph = null;
  }
  const exploring = graph?.status === "active" ? EXPLORATION_NODES.has(graph.currentNode) : ["explore", "plan", undefined].includes(contract.phase);
  return exploring;
}

// A guard switched off by the environment is shown to the person (systemMessage) and told to the model, in
// every repository, with or without a task contract.
export function withGuardWarning(output, source = process.env) {
  const warning = guardWarning(source);
  if (!warning) return output;
  const json = output?.json ?? {};
  const context = json.hookSpecificOutput?.additionalContext;
  return {
    json: {
      ...json,
      systemMessage: warning,
      hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: context ? `${warning}\n\n${context}` : warning },
    },
  };
}

function recordTiming(root, payload) {
  if (process.env.DELIVERYIQ_HOOK_TIMING !== "1" || !root) return;
  try {
    appendFileSync(join(stateDir(root), "hook-timing.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), hook: "task-state", event: payload?.hook_event_name ?? null, tool: payload?.tool_name ?? null, ms: Date.now() - started })}\n`);
  } catch {
    // timing is optional telemetry
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let payload = {};
  let root = null;
  try {
    payload = JSON.parse((await readStdin()) || "{}");
  } catch {
    payload = {};
  }
  try {
    root = contractRoot(payload?.cwd || process.cwd());
    let output = null;
    if (root && worthHandling(payload, root)) {
      const { handleEvent } = await import("./lib/task-hook.mjs");
      output = handleEvent(payload);
    }
    if (payload?.hook_event_name === "SessionStart") output = withGuardWarning(output);
    if (output?.stdout) process.stdout.write(`${output.stdout}
`);
    else if (output?.json) process.stdout.write(`${JSON.stringify(output.json)}
`);
  } catch (error) {
    // Non-blocking and visible: exit 1 shows stderr without stopping the session or the tool.
    process.stderr.write(`DeliveryIQ task-state hook failed (${error.message}). Task state may be stale; run task-checkpoint.mjs write manually.
`);
    process.exitCode = 1;
  }
  recordTiming(root, payload);
}
