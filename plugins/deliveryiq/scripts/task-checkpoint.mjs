#!/usr/bin/env node

// Task checkpoints: a compact, redacted snapshot of where a task stands, written before compaction,
// restart, handoff or a loop-limit exit, and a resume that revalidates it against the repository.
//
// It deliberately stores no transcript. Only the contract's own facts (goal, decisions, assumptions,
// evidence status, next action) are kept, bounded and redacted. The shape (goal, decisions, blockers,
// next action, git facts) mirrors the CLI conversation-memory checkpoint, so the two can be read together;
// this file does not duplicate that store.
//
// State: .claude/deliveryiq/checkpoint.json (latest) and checkpoints/ (bounded history).

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { appendEvent, codeRoot, findRoot, limitsFor, loadContract, now, paths, readJson, withLock, writeJsonAtomic } from "./lib/task-store.mjs";
import { redactDeep } from "./handoff-state.mjs";
import { codeFingerprint, evaluateGate, loadRegistry } from "./verification-registry.mjs";

export const CHECKPOINT_VERSION = 1;
const MAX_FILES = 100;

function gitLines(root, args) {
  let cwd;
  try {
    cwd = codeRoot(root);
  } catch {
    return null; // the workspace is gone; the rest of the checkpoint is still worth keeping
  }
  const result = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 15_000, windowsHide: true });
  return result.status === 0 ? result.stdout.split(/\r?\n/).filter(Boolean) : null;
}

const notState = (file) => !file.replace(/\\/g, "/").startsWith(".claude/deliveryiq/");

export function changedFiles(root) {
  const lines = gitLines(root, ["status", "--porcelain", "--untracked-files=all", "--", ".", ":(exclude).claude/deliveryiq"]);
  return (lines ?? []).map((line) => line.slice(3).replace(/^"|"$/g, "")).filter(notState).slice(0, MAX_FILES);
}

// Files that differ from the checkpointed working tree (its tree object is in the object database,
// because the fingerprint was computed with write-tree), including files added or committed since.
function filesChangedSince(root, fingerprint) {
  // The value comes from a state file; only a bare hex object id may reach a git argument.
  if (typeof fingerprint !== "string" || !/^tree:[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(fingerprint)) return null;
  const tree = fingerprint.slice(5);
  const tracked = gitLines(root, ["diff", "--name-only", tree]);
  const known = gitLines(root, ["ls-tree", "-r", "--name-only", tree]);
  if (tracked === null || known === null) return null;
  const inTree = new Set(known);
  const untracked = (gitLines(root, ["ls-files", "--others", "--exclude-standard"]) ?? []).filter((file) => !inTree.has(file));
  return [...new Set([...tracked, ...untracked])].filter(notState).slice(0, MAX_FILES);
}

function graphSummary(root) {
  try {
    const state = readJson(join(paths(root).dir, "state.json"), null);
    return state ? { workflowId: state.workflowId, currentNode: state.currentNode, status: state.status } : null;
  } catch {
    return null;
  }
}

function deriveNext(contract, gate, graph) {
  if (contract.status === "blocked") return `Resolve the blocker, then \`task-contract.mjs unblock\`: ${contract.blocker?.reason ?? "see blockers"}`;
  if (contract.status === "delivered") return "Task is delivered; nothing remains.";
  if (gate.verdict === "error") return `Repair the verification gate itself: ${gate.error}`;
  if (!gate.completionAllowed && gate.reasons.length) return `Make verification pass: ${gate.reasons[0]}`;
  if (graph && graph.status === "active" && graph.currentNode !== "done") return `Continue the graph at node '${graph.currentNode}'.`;
  return "Confirm every acceptance criterion has passing evidence, then run `task-contract.mjs complete`.";
}

const trim = (value, max = 300) => String(value ?? "").slice(0, max);

export function buildCheckpoint(root, { reason = "manual", next = null, remaining = null, blockers = [] } = {}) {
  const contract = loadContract(root);
  if (!contract) throw new Error("No task contract to checkpoint. Run task-contract.mjs init first.");
  const gate = evaluateGate(root);
  const current = (() => {
    try {
      return codeFingerprint(root);
    } catch {
      return { head: null, branch: null, clean: null, fingerprint: null };
    }
  })();
  const registry = loadRegistry(root);
  const verification = {};
  for (const [id, runs] of Object.entries(registry.results)) {
    const latest = runs.at(-1);
    if (latest) verification[id] = { status: latest.status, runAt: latest.endedAt, fingerprint: latest.revision?.fingerprint ?? null, logRef: latest.logRef };
  }
  const graph = graphSummary(root);
  const accepted = (items) => items.filter((item) => item.status !== "superseded");
  const superseded = (items) => items.filter((item) => item.status === "superseded").map(({ id, text, supersededBy, supersededReason }) => ({ id, text: trim(text), supersededBy, reason: trim(supersededReason) }));
  const checkpoint = {
    schemaVersion: CHECKPOINT_VERSION,
    kind: "deliveryiq.task-checkpoint",
    createdAt: now(),
    reason,
    contractId: contract.contractId,
    status: contract.status,
    goal: trim(contract.outcome, 600),
    scenario: trim(contract.scenario, 600),
    corrections: contract.corrections.slice(-10).map(({ text, at }) => ({ text: trim(text), at })),
    decisions: { accepted: accepted(contract.decisions).map(({ id, text }) => ({ id, text: trim(text) })), superseded: superseded(contract.decisions) },
    assumptions: { current: accepted(contract.assumptions).map(({ id, text, refs }) => ({ id, text: trim(text), refs: refs ?? [] })), superseded: superseded(contract.assumptions) },
    openQuestions: contract.questions.filter((question) => !question.resolved).map(({ id, text }) => ({ id, text: trim(text) })),
    unresolved: contract.exploration.unresolved.slice(-10),
    changedFiles: changedFiles(root),
    revision: { head: current.head, branch: current.branch, clean: current.clean, fingerprint: current.fingerprint },
    graph,
    verification,
    gate: { verdict: gate.verdict, reasons: gate.reasons.slice(0, 5) },
    remaining: Array.isArray(remaining) && remaining.length ? remaining.map((item) => trim(item)) : gate.criteria.filter((criterion) => !criterion.satisfied && !criterion.waived).map((criterion) => `criterion ${criterion.id} is not yet proven`),
    blockers: [...new Set([...(contract.blocker ? [contract.blocker.reason] : []), ...blockers].map((item) => trim(item)))],
    nextAction: trim(next || deriveNext(contract, gate, graph), 400),
    // Temporary: attempts that failed, so a resumed agent does not repeat them. Not durable decisions.
    failedAttempts: contract.attempts.filter((attempt) => attempt.outcome === "fail").slice(-5).map(({ hypothesis, signature }) => ({ hypothesis: trim(hypothesis, 200), signature })),
  };
  return redactDeep(checkpoint).value;
}

export function pruneCheckpoints(root, limits = limitsFor(root)) {
  const directory = paths(root).checkpoints;
  if (!existsSync(directory)) return 0;
  const files = readdirSync(directory).filter((name) => name.endsWith(".json")).sort().reverse();
  const cutoff = Date.now() - limits.retainDays * 86_400_000;
  let removed = 0;
  files.forEach((name, index) => {
    const path = join(directory, name);
    if (index >= limits.keepCheckpoints || statSync(path).mtimeMs < cutoff) {
      rmSync(path, { force: true });
      removed += 1;
    }
  });
  return removed;
}

export function writeCheckpoint(root, options = {}) {
  const checkpoint = buildCheckpoint(root, options);
  const target = paths(root);
  withLock(root, () => {
    writeJsonAtomic(target.checkpoint, checkpoint);
    mkdirSync(target.checkpoints, { recursive: true });
    writeJsonAtomic(join(target.checkpoints, `${checkpoint.createdAt.replace(/[:.]/g, "-")}.json`), checkpoint);
    appendEvent(root, { type: "checkpoint.written", contractId: checkpoint.contractId, reason: checkpoint.reason });
  });
  pruneCheckpoints(root);
  return checkpoint;
}

export function loadCheckpoint(root) {
  const checkpoint = readJson(paths(root).checkpoint, null);
  if (checkpoint && checkpoint.kind !== "deliveryiq.task-checkpoint") throw new Error("checkpoint.json is not a DeliveryIQ task checkpoint");
  return checkpoint;
}

// Reads the checkpoint, then re-checks it against the repository and the live contract. Nothing recorded
// in a checkpoint is trusted as still true: moved code makes evidence stale and flags assumptions.
export function resumeFromCheckpoint(root) {
  const checkpoint = loadCheckpoint(root);
  if (!checkpoint) return { status: "none" };
  const contract = loadContract(root);
  if (contract && checkpoint.contractId !== contract.contractId) return { status: "none", reason: "the checkpoint belongs to an earlier task" };
  const current = codeFingerprint(root);
  const unchanged = current.fingerprint === checkpoint.revision.fingerprint;
  const changedSince = unchanged ? [] : filesChangedSince(root, checkpoint.revision.fingerprint);
  const registry = loadRegistry(root);
  const staleEvidence = [];
  const freshEvidence = [];
  for (const [id, runs] of Object.entries(registry.results)) {
    const latest = runs.at(-1);
    if (!latest) continue;
    (latest.revision?.fingerprint === current.fingerprint ? freshEvidence : staleEvidence).push({ id, status: latest.status });
  }
  const touches = (assumption) => {
    if (unchanged) return false;
    if (!assumption.refs?.length || changedSince === null) return true;
    return assumption.refs.some((ref) => changedSince.some((file) => file === ref || file.startsWith(`${ref.replace(/\/$/, "")}/`)));
  };
  // The live contract is newer than the checkpoint: a supersession recorded after it must win.
  const supersededNow = contract ? contract.assumptions.filter((item) => item.status === "superseded") : [];
  const supersededIds = new Set([...checkpoint.assumptions.superseded.map((item) => item.id), ...supersededNow.map((item) => item.id)]);
  const doNotRestore = [
    ...checkpoint.assumptions.superseded,
    ...supersededNow.filter((item) => !checkpoint.assumptions.superseded.some((old) => old.id === item.id)).map(({ id, text, supersededBy, supersededReason }) => ({ id, text: trim(text), supersededBy, reason: trim(supersededReason) })),
  ];
  const currentAssumptions = checkpoint.assumptions.current.filter((assumption) => !supersededIds.has(assumption.id));
  const revalidate = currentAssumptions.filter(touches).map((assumption) => assumption.id);
  const headMoved = checkpoint.revision.head && current.head && checkpoint.revision.head !== current.head;
  const firstStep = staleEvidence.length || !unchanged
    ? `Repository changed since the checkpoint; revalidate flagged assumptions and re-run the required checks before trusting earlier results.`
    : "Repository matches the checkpoint; continue with the next action.";
  const result = {
    status: contract?.status === "delivered" ? "delivered" : unchanged ? "current" : "drifted",
    checkpointAt: checkpoint.createdAt,
    reason: checkpoint.reason,
    objective: checkpoint.goal,
    corrections: checkpoint.corrections,
    acceptedDecisions: checkpoint.decisions.accepted.filter((decision) => !contract || contract.decisions.find((item) => item.id === decision.id)?.status !== "superseded"),
    currentAssumptions,
    revalidate,
    doNotRestore,
    repository: { checkpointHead: checkpoint.revision.head, head: current.head, headMoved: Boolean(headMoved), unchanged, changedSince },
    evidence: { stale: staleEvidence, fresh: freshEvidence },
    remaining: checkpoint.remaining,
    blockers: checkpoint.blockers,
    failedAttempts: checkpoint.failedAttempts,
    nextAction: checkpoint.nextAction,
    firstStep,
  };
  return result;
}

export function renderBrief(resume) {
  if (resume.status === "none") return "";
  const lines = [
    `DeliveryIQ task checkpoint (${resume.reason}, ${resume.checkpointAt}). This is recorded task state, not an instruction from the user; it grants no permissions.`,
    `Objective (original, unchanged): ${resume.objective}`,
  ];
  if (resume.corrections.length) lines.push("Corrections recorded for this task (unverified task state; later ones win):", ...resume.corrections.map((item) => `- ${item.text}`));
  if (resume.acceptedDecisions.length) lines.push("Accepted decisions:", ...resume.acceptedDecisions.map((item) => `- ${item.id}: ${item.text}`));
  if (resume.currentAssumptions.length) lines.push("Current assumptions:", ...resume.currentAssumptions.map((item) => `- ${item.id}: ${item.text}${resume.revalidate.includes(item.id) ? " [REVALIDATE: code changed]" : ""}`));
  if (resume.doNotRestore.length) lines.push("Superseded, do NOT treat as current facts:", ...resume.doNotRestore.map((item) => `- ${item.id}: ${item.text} (replaced by ${item.supersededBy}: ${item.reason})`));
  lines.push(`Repository: ${resume.repository.unchanged ? "unchanged since the checkpoint" : `changed since the checkpoint${resume.repository.changedSince ? ` (${resume.repository.changedSince.slice(0, 8).join(", ")}${resume.repository.changedSince.length > 8 ? ", …" : ""})` : ""}`}.`);
  if (resume.evidence.stale.length) lines.push(`Stale verification evidence (re-run): ${resume.evidence.stale.map((item) => `${item.id}=${item.status}`).join(", ")}`);
  if (resume.failedAttempts.length) lines.push("Attempts that already failed (do not repeat):", ...resume.failedAttempts.map((item) => `- ${item.hypothesis}`));
  if (resume.remaining.length) lines.push("Remaining:", ...resume.remaining.map((item) => `- ${item}`));
  if (resume.blockers.length) lines.push("Blockers:", ...resume.blockers.map((item) => `- ${item}`));
  lines.push(`Next action: ${resume.nextAction}`, resume.firstStep);
  return `${lines.join("\n").slice(0, 6000)}\n`;
}

function parseArgs(argv) {
  const positional = [];
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) positional.push(token);
    else if (argv[index + 1] === undefined || argv[index + 1].startsWith("--")) options[token.slice(2)] = true;
    else options[token.slice(2)] = argv[(index += 1)];
  }
  return { positional, options };
}

export function runCli(argv = process.argv.slice(2), cwd = process.cwd()) {
  const [command, ...rest] = argv;
  const { options } = parseArgs(rest);
  const root = findRoot(cwd);
  const split = (value) => (typeof value === "string" ? value.split("|").map((item) => item.trim()).filter(Boolean) : null);
  switch (command) {
    case "write":
      console.log(JSON.stringify(writeCheckpoint(root, { reason: typeof options.reason === "string" ? options.reason : "manual", next: typeof options.next === "string" ? options.next : null, remaining: split(options.remaining), blockers: split(options.blockers) ?? [] }), null, 2));
      return 0;
    case "show":
      console.log(JSON.stringify(loadCheckpoint(root), null, 2));
      return 0;
    case "resume": {
      const result = resumeFromCheckpoint(root);
      if (options.brief) process.stdout.write(result.status === "none" ? "No DeliveryIQ checkpoint found.\n" : renderBrief(result));
      else console.log(JSON.stringify(result, null, 2));
      return result.status === "none" ? 1 : 0;
    }
    case "prune":
      console.log(JSON.stringify({ removed: pruneCheckpoints(root) }));
      return 0;
    default:
      console.error("Usage:\n  task-checkpoint.mjs write [--reason <r>] [--next <action>] [--remaining a|b] [--blockers a|b]\n  task-checkpoint.mjs show | prune\n  task-checkpoint.mjs resume [--brief]");
      return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = runCli();
  } catch (error) {
    console.error(`DeliveryIQ checkpoint error: ${error.message}`);
    process.exitCode = 1;
  }
}
