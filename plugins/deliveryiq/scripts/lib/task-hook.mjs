// Handler for the task-state hook events (it does nothing when no task contract exists):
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
import { isAbsolute, relative, resolve } from "node:path";

import { matchesAny } from "./glob-match.mjs";
import { findRoot, limitsFor, loadContract, paths, readJson, sha, updateContract } from "./task-store.mjs";
import { canonical, checkoutRoot, readMarker } from "./workspace-marker.mjs";
import { assessLoops } from "../task-contract.mjs";
import { codeFingerprint } from "../verification-registry.mjs";
import { renderBrief, resumeFromCheckpoint, writeCheckpoint } from "../task-checkpoint.mjs";

const EXPLORATION_PHASES = new Set(["explore", "plan"]);
const EXPLORATION_NODES = new Set(["intake", "analyze", "challenge", "plan"]);
const TEST_PATH = /(?:^|\/)(?:tests?|__tests__|spec|e2e)\/|\.(?:test|spec)\.[\w]+$/i;

// The repository-relative path of `file`, or null when it lies outside the repository (a scratchpad, the OS
// temp directory, another checkout): such files are not part of the task and must never enter its contract.
export function relativePath(root, file) {
  if (typeof file !== "string" || !file) return null;
  let base = root;
  if (isAbsolute(file)) {
    // A file in one of this delivery's worktrees is named by its path in the repository, not by where it lies.
    const checkout = checkoutRoot(file);
    const marker = checkout ? readMarker(checkout) : null;
    if (marker && canonical(marker.stateRoot) === canonical(root)) base = checkout;
  }
  const outside = (value) => !value || value === ".." || value.startsWith("../") || isAbsolute(value) || /^[A-Za-z]:/.test(value);
  const clean = (value) => value.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!isAbsolute(file)) {
    const value = clean(file);
    return outside(value) ? null : value;
  }
  // Inside or outside is decided on canonical paths (links, short names, case); the name keeps its spelling.
  const real = clean(relative(canonical(base), canonical(file)));
  if (outside(real)) return null;
  const spelled = clean(relative(base, file));
  return outside(spelled) ? real : spelled;
}

function currentPhase(root, contract) {
  try {
    const graph = readJson(resolve(paths(root).dir, "state.json"), null);
    if (graph?.status === "active") return EXPLORATION_NODES.has(graph.currentNode) ? "explore" : "other";
  } catch {
    // an unreadable graph falls back to the contract's own phase
  }
  return contract.phase ?? "explore";
}

function additional(event, text) {
  return { hookSpecificOutput: { hookEventName: event, additionalContext: text.slice(0, 4000) } };
}

export function handleEvent(payload, cwd = process.cwd(), { env = process.env } = {}) {
  const root = findRoot(resolve(payload?.cwd || cwd));
  if (!existsSync(paths(root).contract)) return null;
  const contract = loadContract(root);
  if (!contract) return null;
  const limits = limitsFor(root, env);
  const event = payload?.hook_event_name;

  if (event === "PreCompact") {
    if (contract.status === "delivered" || contract.status === "abandoned") return null;
    const checkpoint = writeCheckpoint(root, { reason: `precompact-${payload?.trigger ?? "unknown"}` });
    return {
      stdout: `Preserve in the summary: the original objective (${checkpoint.goal.slice(0, 160)}), the user's later corrections, accepted decisions, which assumptions were superseded, the verification results and the exact next action. Full task state is saved at ${paths(root).checkpoint}.`,
    };
  }

  if (event === "SessionStart") {
    if (contract.status === "delivered" || contract.status === "abandoned") return null;
    const resume = resumeFromCheckpoint(root);
    if (resume.status === "none") return null;
    const note = payload?.source === "startup" ? "An unfinished task was left in this repository. Use it only if the user's request continues that task. " : "";
    return { json: additional("SessionStart", `${note}${renderBrief(resume)}`) };
  }

  if (event === "PostToolUse") {
    if (contract.status !== "active") return null;
    const tool = payload?.tool_name;
    const input = payload?.tool_input ?? {};
    const messages = [];

    // Reads outside the repository (scratchpads, other checkouts) are not exploration of this task.
    const outsideRead = tool === "Read" && typeof input.file_path === "string" && isAbsolute(input.file_path) && relativePath(root, input.file_path) === null;
    const target = tool === "Read" && !outsideRead ? relativePath(root, input.file_path) : null;
    // A file read again changes nothing: the contract is not rewritten for it.
    const repeatRead = tool === "Read" && target && contract.exploration?.reads?.includes(target);
    if (["Read", "Grep", "Glob"].includes(tool) && !outsideRead && !repeatRead && EXPLORATION_PHASES.has(currentPhase(root, contract))) {
      const result = updateContract(root, (current) => {
        if (current.status !== "active") return { notify: false, reads: 0, searches: 0 }; // finished meanwhile: never touch it
        const exploration = current.exploration;
        if (target && !exploration.reads.includes(target) && exploration.reads.length < 1000) exploration.reads.push(target);
        if (tool !== "Read") exploration.searches += 1;
        const over = exploration.reads.length >= limits.maxFiles || exploration.searches >= limits.maxSearches;
        const notify = over && !exploration.notified;
        if (notify) exploration.notified = true;
        return { notify, reads: exploration.reads.length, searches: exploration.searches };
      }).result;
      if (result.notify) {
        messages.push(`Exploration budget reached (${result.reads} files read, ${result.searches} searches; limits ${limits.maxFiles}/${limits.maxSearches}). Enough evidence usually exists to act: record what is still unknown with \`task-contract.mjs unresolved --text "..."\`, then move on to the plan instead of scanning further.`);
      }
    }

    if (["Edit", "Write", "NotebookEdit", "MultiEdit"].includes(tool)) {
      const file = relativePath(root, input.file_path ?? input.notebook_path);
      const watched = contract.likelyFiles;
      if (file && watched.length && !/^\.claude\/(?:deliveryiq|asterweave)(?:\/|$)/.test(file) && !TEST_PATH.test(file) && !matchesAny(watched, file)) {
        const result = updateContract(root, (current) => {
          if (current.status !== "active") return { count: current.drift.paths.length, loops: { triggers: [] } };
          if (!current.drift.paths.includes(file)) current.drift.paths = [...current.drift.paths, file].slice(-50);
          return { count: current.drift.paths.length, loops: assessLoops(current, limits) };
        }, { type: "scope.drift", file }).result;
        messages.push(`${file} is outside the task contract's likely files. If the change belongs to this task, widen it with \`task-contract.mjs update\`; if not, revert it.`);
        if (result.loops.triggers.some((item) => item.kind === "scope-drift")) {
          writeCheckpoint(root, { reason: "loop-limit", blockers: result.loops.triggers.map((item) => item.detail) });
          messages.push(`Scope drift threshold reached (${result.count} out-of-scope edits). A checkpoint was saved: continue from it in a fresh session with a revised hypothesis. DeliveryIQ cannot clear the context itself.`);
        }
      }
    }
    return messages.length ? { json: additional("PostToolUse", messages.join("\n")) } : null;
  }

  if (event === "PostToolUseFailure") {
    if (contract.status !== "active") return null;
    const command = payload?.tool_input?.command ?? payload?.tool_input?.script;
    if (typeof command !== "string" || !command.trim()) return null;
    let state = "";
    try {
      state = codeFingerprint(root).fingerprint; // the same command on different code is a different attempt
    } catch {
      state = "";
    }
    const key = sha(`${command.trim().replace(/\s+/g, " ")}|${state}`).slice(0, 12);
    const result = updateContract(root, (current) => {
      current.failedCommands[key] = (current.failedCommands[key] ?? 0) + 1;
      return { count: current.failedCommands[key], loops: assessLoops(current, limits) };
    }).result;
    if (result.count === limits.identicalAttemptLimit) {
      writeCheckpoint(root, { reason: "loop-limit", blockers: [`the same command failed ${result.count} times`] });
      return { json: additional("PostToolUseFailure", `The identical command has now failed ${result.count} times. Repeating it will not change the outcome. A checkpoint was saved; form a different hypothesis (check the failure signature, use \`task-contract.mjs attempt start --hypothesis ...\`), or continue in a fresh session from the checkpoint.`) };
    }
  }
  return null;
}

