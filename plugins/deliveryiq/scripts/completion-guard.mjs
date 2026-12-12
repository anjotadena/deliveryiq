#!/usr/bin/env node

// PreToolUse hook (Edit|Write|NotebookEdit) enforcing the write-ownership boundary of an active
// `/deliveryiq:complete-project` module worker (see references/project-completion.md, Phase 12).
//
// Ownership is not centrally polled: each worker writes its own bounded manifest to
// `.claude/deliveryiq/completion-worker.json` inside its isolated worktree as its first action
// (see the worker context-manifest contract). A batch worktree (references/batch-delivery.md) instead carries
// its boundary in the ownership marker batch-state.mjs wrote when the assignment was claimed; that one is found
// from the edited file, so it also binds an agent whose session directory is the main checkout. This hook reads that local file and denies any
// Edit/Write/NotebookEdit whose target path is not inside the worker's `write` (or
// orchestrator-approved `approvedShared`) boundary. A session with no such manifest is not a
// completion worker, so this hook is a no-op for every other DeliveryIQ workflow.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { PERMISSION_CONTROL, PROTECTED_RECORD } from "./lib/command-intent.mjs";
import { matchesAny, normalizePath } from "./lib/glob-match.mjs";
import { stateDir, envVar } from "./lib/paths.mjs";
import { repoRoot, resolveMode } from "./lib/permission-policy.mjs";
import { checkoutRoot, readMarker } from "./lib/workspace-marker.mjs";

const WRITE_TOOLS = new Set(["Edit", "Write", "NotebookEdit"]);

function manifestPath(cwd) {
  return join(stateDir(cwd), "completion-worker.json");
}

function relativeToCwd(filePath, cwd) {
  const absoluteFile = resolve(filePath);
  const absoluteCwd = resolve(cwd);
  if (absoluteFile.toLowerCase().startsWith(absoluteCwd.toLowerCase())) {
    return normalizePath(absoluteFile.slice(absoluteCwd.length));
  }
  return normalizePath(filePath);
}

function denyResult(manifest, path, reason) {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: `WRITE DENIED — worker '${manifest.workstreamId}' (${manifest.module}) attempted '${path}'. ${reason}`,
    },
  };
}

const protect = (reason) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `DeliveryIQ: ${reason}.` } });

// Authorization records are written only by the scripts (a direct edit forges approval); permission settings and
// plugin hook wiring are not changed by an active delivery. Everything else, docs and tests that talk about
// authorization included, is an ordinary file.
// The nearest task contract up to the repository root (or a worktree's owning checkout); unreadable counts as active.
function contractActive(cwd) {
  let directory = resolve(cwd);
  for (;;) {
    const file = join(stateDir(directory), "contract.json");
    if (existsSync(file)) {
      try {
        return JSON.parse(readFileSync(file, "utf8"))?.status === "active";
      } catch {
        return true;
      }
    }
    if (existsSync(join(directory, ".git"))) {
      const owner = readMarker(directory)?.stateRoot;
      return owner && resolve(owner) !== directory ? contractActive(owner) : false;
    }
    const parent = dirname(directory);
    if (parent === directory) return false;
    directory = parent;
  }
}

function protectedTarget(filePath, cwd) {
  if (envVar("DISABLE_DESTRUCTIVE_GUARD") === "1") return null;
  const absolute = resolve(cwd, filePath);
  if (PROTECTED_RECORD.path.test(absolute)) {
    return protect(`${filePath} is an authorization record written only by the DeliveryIQ scripts; editing it directly would forge approval. Use task-contract.mjs, graph-state.mjs or claude-config.mjs`);
  }
  if (PERMISSION_CONTROL.path.test(absolute)) {
    if (contractActive(cwd)) return protect(`${filePath} holds Claude Code permission controls; an autonomous delivery does not change them, the user does`);
  }
  return null;
}

export function evaluateWrite(payload, cwd = process.cwd()) {
  const decision = evaluateBoundaries(payload, cwd);
  if (decision || !WRITE_TOOLS.has(payload?.tool_name)) return decision;
  // Strict permission mode asks before every file write; every other mode leaves writes to Claude Code.
  if (envVar("DISABLE_DESTRUCTIVE_GUARD") !== "1" && resolveMode(repoRoot(cwd)).mode === "strict") {
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: "DeliveryIQ (strict mode): strict permission mode asks before every file write." } };
  }
  return null;
}

function evaluateBoundaries(payload, cwd) {
  const toolName = payload?.tool_name;
  if (!WRITE_TOOLS.has(toolName)) return null;
  const filePath = payload?.tool_input?.file_path ?? payload?.tool_input?.notebook_path;
  if (typeof filePath !== "string" || !filePath.trim()) return null;
  const guarded = protectedTarget(filePath, cwd);
  if (guarded) return guarded;
  if (envVar("DISABLE_OWNERSHIP_GUARD") === "1") return null;

  const path = manifestPath(cwd);
  let manifest;
  let base = cwd;
  if (existsSync(path)) {
    try {
      manifest = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      return null;
    }
  } else {
    base = checkoutRoot(resolve(cwd, filePath));
    manifest = base ? readMarker(base)?.guard : null;
  }
  if (!manifest?.workstreamId) return null; // neither a worker nor a guarded workspace: not our concern

  const relative = relativeToCwd(resolve(cwd, filePath), base);
  const deny = manifest.deny || [];
  const write = manifest.write || [];
  const approvedShared = manifest.approvedShared || [];
  const shared = manifest.shared || [];

  if (matchesAny(deny, relative)) {
    return denyResult(manifest, relative, "Path is owned by another workstream.");
  }
  if (matchesAny(write, relative) || matchesAny(approvedShared, relative)) {
    return null;
  }
  if (matchesAny(shared, relative)) {
    return denyResult(
      manifest,
      relative,
      "Path is shared/core code. File a Shared Change Request with the orchestrator instead of editing it directly.",
    );
  }
  return denyResult(manifest, relative, "Path is outside this workstream's approved write boundary.");
}

async function readStdin() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  return input;
}

export async function runHook(rawInput, cwd = process.cwd()) {
  let payload;
  try {
    payload = JSON.parse(rawInput || "{}");
  } catch {
    return { exitCode: 0, stdout: "" };
  }
  const decision = evaluateWrite(payload, cwd);
  if (!decision) return { exitCode: 0, stdout: "" };
  return { exitCode: 0, stdout: JSON.stringify(decision) };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const result = await runHook(await readStdin());
  if (result.stdout) process.stdout.write(`${result.stdout}\n`);
  process.exitCode = result.exitCode;
}
