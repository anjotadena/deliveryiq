#!/usr/bin/env node

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";

import { findRoot, loadContract } from "./lib/task-store.mjs";
import { ownerRoot } from "./lib/workspace-marker.mjs";
import { evaluateGate } from "./verification-registry.mjs";
import { stateDir } from "./lib/paths.mjs";

// Nodes whose `pass` is a claim that the code works: with an active task contract they need a passing,
// fresh verification gate, so a failed or stale required check cannot be waved through.
const GATED_NODES = new Set(["test", "verify", "review", "submit-pr"]);
// Only the lightweight path (low risk, few files) may skip ceremony, and only these nodes.
const LIGHTWEIGHT_SKIPPABLE = new Set(["challenge"]);

export const NODE_ORDER = [
  "intake",
  "analyze",
  "challenge",
  "plan",
  "approve",
  "implement",
  "test",
  "verify",
  "review",
  "submit-pr",
  "monitor-pipeline",
  "resolve-review-comments",
  "update-work-item",
];

export const NODE_CONTRACTS = {
  intake: { maxAttempts: 2, evidence: ["task"] },
  analyze: { maxAttempts: 2, evidence: ["repository", "baseline"] },
  challenge: { maxAttempts: 2, evidence: ["requirements"] },
  plan: { maxAttempts: 2, evidence: ["plan"] },
  approve: { maxAttempts: 1, evidence: ["approval"] },
  implement: { maxAttempts: 3, evidence: ["change"] },
  test: { maxAttempts: 3, evidence: ["unit-test", "integration-test"] },
  verify: { maxAttempts: 2, evidence: ["acceptance"] },
  review: { maxAttempts: 2, evidence: ["code-review", "security-review"] },
  "submit-pr": { maxAttempts: 2, evidence: ["pull-request"] },
  "monitor-pipeline": { maxAttempts: 3, evidence: ["pipeline"] },
  "resolve-review-comments": { maxAttempts: 3, evidence: ["review-comments"] },
  "update-work-item": { maxAttempts: 2, evidence: ["work-item-update"] },
};

const OUTCOMES = new Set([
  "pass",
  "fail-retryable",
  "fail-replan",
  "blocked",
  "needs-human",
  "policy-denied",
  "security-escalation",
  "abort",
]);

function paths(cwd = process.cwd()) {
  const directory = stateDir(ownerRoot(resolve(cwd))); // a batch worktree keeps no state of its own
  return {
    directory,
    state: resolve(directory, "state.json"),
    events: resolve(directory, "events.jsonl"),
  };
}

function now() {
  return new Date().toISOString();
}

function blankNode(name) {
  return {
    status: "pending",
    attempts: 0,
    maxAttempts: NODE_CONTRACTS[name].maxAttempts,
    startedAt: null,
    completedAt: null,
    outcome: null,
    evidence: [],
    failureSignatures: [],
  };
}

function parseOptions(argv) {
  const positional = [];
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      positional.push(token);
      continue;
    }
    const key = token.slice(2);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      options[key] = true;
    } else {
      options[key] = value;
      index += 1;
    }
  }
  return { positional, options };
}

function atomicWrite(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  try {
    renameSync(temporary, file);
  } catch (error) {
    if (existsSync(file)) {
      unlinkSync(file);
      renameSync(temporary, file);
    } else {
      throw error;
    }
  }
}

function appendEvent(file, event) {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify({ at: now(), ...event })}\n`, { mode: 0o600 });
}

export function loadState(cwd = process.cwd()) {
  const target = paths(cwd).state;
  if (!existsSync(target)) {
    throw new Error("No active DeliveryIQ state. Run graph-state.mjs init --goal \"...\" first.");
  }
  return JSON.parse(readFileSync(target, "utf8"));
}

function saveState(state, event, cwd = process.cwd()) {
  const target = paths(cwd);
  state.updatedAt = now();
  atomicWrite(target.state, state);
  appendEvent(target.events, { workflowId: state.workflowId, ...event });
  return state;
}

export function initialize({ goal, source = null, force = false, cwd = process.cwd() }) {
  if (!goal?.trim()) throw new Error("--goal is required");
  const target = paths(cwd);
  if (existsSync(target.state) && !force) {
    const existing = JSON.parse(readFileSync(target.state, "utf8"));
    if (!["completed", "aborted"].includes(existing.status)) {
      throw new Error(`Workflow ${existing.workflowId} is still ${existing.status}. Resume, abort, or pass --force.`);
    }
  }
  const timestamp = now();
  const state = {
    schemaVersion: 1,
    workflowId: randomUUID(),
    goal: goal.trim(),
    source,
    status: "active",
    currentNode: "intake",
    nodes: Object.fromEntries(NODE_ORDER.map((name) => [name, blankNode(name)])),
    stackProfile: null,
    approvals: [],
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  mkdirSync(target.directory, { recursive: true });
  writeFileSync(target.events, "", { mode: 0o600 });
  return saveState(state, { type: "workflow.initialized", goal: state.goal, source }, cwd);
}

function assertNode(node) {
  if (!NODE_ORDER.includes(node)) throw new Error(`Unknown node: ${node}`);
}

function assertCanEnter(state, node) {
  assertNode(node);
  if (state.status !== "active") throw new Error(`Workflow is ${state.status}, not active.`);
  if (node !== state.currentNode) {
    throw new Error(`Cannot enter ${node}; current node is ${state.currentNode}.`);
  }
  if (["passed", "skipped"].includes(state.nodes[node].status)) {
    throw new Error(`${node} is already ${state.nodes[node].status}.`);
  }
}

export function enterNode(node, cwd = process.cwd()) {
  const state = loadState(cwd);
  assertCanEnter(state, node);
  const record = state.nodes[node];
  if (record.attempts >= record.maxAttempts) {
    state.status = "blocked";
    saveState(state, { type: "node.budget-exhausted", node }, cwd);
    throw new Error(`${node} exhausted its ${record.maxAttempts} attempts. Replan or request human direction.`);
  }
  record.status = "running";
  record.attempts += 1;
  record.startedAt = now();
  record.completedAt = null;
  return saveState(state, { type: "node.entered", node, attempt: record.attempts }, cwd);
}

export function addEvidence(node, evidence, cwd = process.cwd()) {
  const state = loadState(cwd);
  assertNode(node);
  if (!evidence.kind?.trim() || !evidence.summary?.trim()) {
    throw new Error("Evidence requires --kind and --summary.");
  }
  if (!new Set(["pass", "fail", "info"]).has(evidence.result)) {
    throw new Error("Evidence --result must be pass, fail, or info.");
  }
  const entry = {
    kind: evidence.kind.trim(),
    summary: evidence.summary.trim(),
    path: evidence.path || null,
    command: evidence.command || null,
    result: evidence.result,
    recordedAt: now(),
  };
  state.nodes[node].evidence.push(entry);
  return saveState(state, { type: "evidence.recorded", node, evidence: entry }, cwd);
}

function latestEvidence(state, node) {
  const latest = new Map();
  for (const item of state.nodes[node].evidence) latest.set(item.kind, item);
  return latest;
}

function missingEvidence(state, node) {
  const latest = latestEvidence(state, node);
  return NODE_CONTRACTS[node].evidence.filter((kind) => {
    const item = latest.get(kind);
    return !item || item.result === "fail";
  });
}

function nextNode(node) {
  const index = NODE_ORDER.indexOf(node);
  return index === NODE_ORDER.length - 1 ? "done" : NODE_ORDER[index + 1];
}

function routeFailure(node, outcome) {
  if (outcome === "fail-replan") return "plan";
  if (outcome === "security-escalation") return "review";
  if (["test", "verify", "review", "monitor-pipeline", "resolve-review-comments"].includes(node)) return "implement";
  return node;
}

function invalidateRange(state, fromNode, throughNode) {
  const start = NODE_ORDER.indexOf(fromNode);
  const end = NODE_ORDER.indexOf(throughNode);
  if (start < 0 || end < start) return;
  for (const name of NODE_ORDER.slice(start, end + 1)) {
    state.nodes[name].status = "pending";
    state.nodes[name].startedAt = null;
    state.nodes[name].completedAt = null;
    state.nodes[name].outcome = null;
  }
}

function assertVerificationGate(node, cwd) {
  const root = findRoot(cwd);
  const contract = loadContract(root);
  // No contract (or a finished one): the original evidence rules apply. A blocked contract still enforces
  // the gate, otherwise exhausting a loop would unlock the very checks that were failing.
  if (!contract || !["active", "blocked"].includes(contract.status)) return;
  const gate = evaluateGate(root);
  if (gate.completionAllowed) return;
  const detail = gate.verdict === "error" ? `the verification gate could not run: ${gate.error}` : gate.reasons.slice(0, 5).join("; ");
  throw new Error(`${node} cannot pass: required verification is not satisfied (${gate.verdict}). ${detail}`);
}

export function skipNode(node, reason, cwd = process.cwd()) {
  const state = loadState(cwd);
  assertNode(node);
  assertCanEnter(state, node);
  if (!reason?.trim()) throw new Error("Skipping a node requires --reason.");
  const contract = loadContract(findRoot(cwd));
  if (contract?.path !== "lightweight" || !LIGHTWEIGHT_SKIPPABLE.has(node)) {
    throw new Error(`${node} cannot be skipped: only ${[...LIGHTWEIGHT_SKIPPABLE].join(", ")} may be skipped, and only on a lightweight-path contract (low risk).`);
  }
  const record = state.nodes[node];
  record.status = "skipped";
  record.outcome = "skipped";
  record.completedAt = now();
  record.skipReason = reason.trim();
  state.currentNode = nextNode(node);
  return saveState(state, { type: "node.skipped", node, reason: reason.trim(), currentNode: state.currentNode }, cwd);
}

export function completeNode(node, outcome, options = {}, cwd = process.cwd()) {
  const state = loadState(cwd);
  assertNode(node);
  if (!OUTCOMES.has(outcome)) throw new Error(`Unsupported outcome: ${outcome}`);
  if (state.nodes[node].status !== "running") {
    throw new Error(`${node} must be running before it can complete.`);
  }
  const record = state.nodes[node];
  record.outcome = outcome;
  record.completedAt = now();

  if (outcome === "pass") {
    const missing = missingEvidence(state, node);
    if (missing.length > 0) {
      throw new Error(`${node} cannot pass; missing evidence kinds: ${missing.join(", ")}`);
    }
    const currentFailures = [...latestEvidence(state, node).values()].filter((item) => item.result === "fail");
    if (currentFailures.length > 0) {
      throw new Error(`${node} cannot pass while its latest evidence still contains failures.`);
    }
    if (GATED_NODES.has(node)) assertVerificationGate(node, cwd);
    record.status = "passed";
    state.currentNode = nextNode(node);
    if (state.currentNode === "done") state.status = "completed";
  } else if (outcome === "abort") {
    record.status = "failed";
    state.status = "aborted";
  } else if (["blocked", "needs-human", "policy-denied", "security-escalation"].includes(outcome)) {
    record.status = "blocked";
    state.status = "blocked";
  } else {
    record.status = "failed";
    if (options.signature) {
      record.failureSignatures.push(options.signature);
      const repeated = record.failureSignatures.filter((value) => value === options.signature).length;
      if (repeated >= 2) {
        state.status = "blocked";
        return saveState(
          state,
          { type: "node.stable-failure", node, outcome, signature: options.signature },
          cwd,
        );
      }
    }
    const destination = routeFailure(node, outcome);
    if (destination !== node) invalidateRange(state, destination, node);
    if (state.nodes[destination].attempts >= state.nodes[destination].maxAttempts) {
      state.status = "blocked";
    } else {
      state.currentNode = destination;
    }
  }
  return saveState(state, { type: "node.completed", node, outcome, currentNode: state.currentNode }, cwd);
}

// Automated approval is a review result, not a grant of authority: it records that the plan was reviewed
// within the scope the user already authorized, and it is only available when the task contract says the
// risk tier allows it. A high-risk plan, a `human` configuration, or a missing review always needs a person.
function assertAutoApprovalAllowed(state, reviewer, cwd) {
  const contract = loadContract(findRoot(cwd));
  if (!contract || contract.status !== "active") throw new Error("Automatic plan approval needs an active task contract (task-contract.mjs init).");
  if (contract.gates?.planApproval !== "auto") {
    throw new Error(`Automatic plan approval is not allowed for this task (risk ${contract.risk?.tier}; ${contract.risk?.reasons?.join("; ") || "configured for human approval"}). Ask the user to approve.`);
  }
  if (!["independent", "local-fallback"].includes(reviewer)) throw new Error("--reviewer must be independent (a fresh reviewer context) or local-fallback (the main session reviewing its own plan).");
  const required = contract.gates.planReview;
  if (required === "independent" && reviewer !== "independent") throw new Error("This risk tier requires an independent plan review.");
  const planReview = [...state.nodes.plan.evidence].reverse().find((item) => item.kind === "plan-review");
  if (!planReview || planReview.result !== "pass") throw new Error("Automatic approval requires passing `plan-review` evidence on the plan node (record the review first).");
  const recorded = [...contract.reviews].reverse().find((review) => review.scope === "plan");
  if (!recorded || recorded.verdict !== "pass") throw new Error("Record the plan review with task-contract.mjs review --scope plan before approving.");
  if (reviewer === "independent" && recorded.kind !== "independent") throw new Error("The recorded plan review is a self-review; it cannot be labeled independent.");
}

export function approve({ by, summary, auto = false, reviewer = null }, cwd = process.cwd()) {
  const current = loadState(cwd);
  if (current.currentNode !== "approve") throw new Error(`Approval is not current; current node is ${current.currentNode}.`);
  if (auto) {
    if (!summary?.trim()) throw new Error("Approval requires --summary.");
    assertAutoApprovalAllowed(current, reviewer, cwd);
    by = `auto:${reviewer}`;
  }
  if (!by?.trim() || !summary?.trim()) throw new Error("Approval requires --by and --summary.");
  if (current.nodes.approve.status !== "running") enterNode("approve", cwd);
  const state = loadState(cwd);
  state.approvals.push({ by: by.trim(), summary: summary.trim(), approvedAt: now(), mode: auto ? "auto" : "human", ...(auto ? { reviewer } : {}) });
  saveState(state, { type: "approval.recorded", by: by.trim(), summary: summary.trim(), mode: auto ? "auto" : "human" }, cwd);
  addEvidence("approve", { kind: "approval", summary: `${by.trim()}: ${summary.trim()}`, result: "pass" }, cwd);
  return completeNode("approve", "pass", {}, cwd);
}

export function resume(cwd = process.cwd()) {
  const state = loadState(cwd);
  if (state.status !== "blocked") throw new Error(`Workflow is ${state.status}; only blocked workflows can resume.`);
  state.status = "active";
  const record = state.nodes[state.currentNode];
  if (record?.status === "blocked") record.status = "pending";
  return saveState(state, { type: "workflow.resumed", currentNode: state.currentNode }, cwd);
}

export function pause(reason, cwd = process.cwd()) {
  const state = loadState(cwd);
  if (state.status !== "active") throw new Error(`Workflow is already ${state.status}.`);
  state.status = "blocked";
  return saveState(state, { type: "workflow.paused", reason: reason || "Paused by user" }, cwd);
}

export function validateState(state) {
  const errors = [];
  for (const node of NODE_ORDER) {
    if (!state.nodes[node]) errors.push(`Missing node: ${node}`);
  }
  if (state.status === "completed") {
    for (const node of NODE_ORDER) {
      if (state.nodes[node]?.status === "skipped" && state.nodes[node].skipReason) continue;
      if (state.nodes[node]?.status !== "passed") errors.push(`${node} is not passed`);
      const missing = state.nodes[node] ? missingEvidence(state, node) : [];
      if (missing.length) errors.push(`${node} missing ${missing.join(", ")}`);
    }
  }
  return errors;
}

function printState(state, compact = false) {
  if (compact) {
    const nodes = Object.fromEntries(
      NODE_ORDER.map((node) => [node, { status: state.nodes[node].status, attempts: state.nodes[node].attempts }]),
    );
    console.log(JSON.stringify({ workflowId: state.workflowId, goal: state.goal, status: state.status, currentNode: state.currentNode, nodes }, null, 2));
  } else {
    console.log(JSON.stringify(state, null, 2));
  }
}

function usage() {
  console.error(`Usage:
  graph-state.mjs init --goal <text> [--source <ref>] [--force]
  graph-state.mjs enter <node>
  graph-state.mjs evidence <node> --kind <kind> --summary <text> --result <pass|fail|info> [--path <path>] [--command <command>]
  graph-state.mjs complete <node> <outcome> [--signature <stable-failure-id>]
  graph-state.mjs approve --by <identity> --summary <text>
  graph-state.mjs approve --auto --reviewer <independent|local-fallback> --summary <text>
  graph-state.mjs skip <node> --reason <text>   (lightweight-path contracts only)
  graph-state.mjs pause [--reason <text>]
  graph-state.mjs resume
  graph-state.mjs status [--compact]
  graph-state.mjs validate`);
}

export function runCli(argv = process.argv.slice(2), cwd = process.cwd()) {
  const [command, ...rest] = argv;
  const { positional, options } = parseOptions(rest);
  let state;
  switch (command) {
    case "init":
      state = initialize({ goal: options.goal, source: options.source || null, force: Boolean(options.force), cwd });
      break;
    case "enter":
      state = enterNode(positional[0], cwd);
      break;
    case "evidence":
      state = addEvidence(positional[0], {
        kind: options.kind,
        summary: options.summary,
        result: options.result || "info",
        path: options.path,
        command: options.command,
      }, cwd);
      break;
    case "complete":
      state = completeNode(positional[0], positional[1], { signature: options.signature }, cwd);
      break;
    case "approve":
      state = approve({ by: options.by, summary: options.summary, auto: Boolean(options.auto), reviewer: typeof options.reviewer === "string" ? options.reviewer : null }, cwd);
      break;
    case "skip":
      state = skipNode(positional[0], options.reason, cwd);
      break;
    case "pause":
      state = pause(options.reason, cwd);
      break;
    case "resume":
      state = resume(cwd);
      break;
    case "status":
      state = loadState(cwd);
      break;
    case "validate": {
      state = loadState(cwd);
      const errors = validateState(state);
      if (errors.length) throw new Error(errors.join("; "));
      break;
    }
    default:
      usage();
      return 2;
  }
  printState(state, Boolean(options.compact));
  return 0;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  try {
    process.exitCode = runCli();
  } catch (error) {
    console.error(`DeliveryIQ state error: ${error.message}`);
    process.exitCode = 1;
  }
}
