#!/usr/bin/env node

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";

import { findRoot, loadConfig, loadContract } from "./lib/task-store.mjs";
import { ownerRoot } from "./lib/workspace-marker.mjs";
import { codeFingerprint, evaluateGate } from "./verification-registry.mjs";
import { stateDir } from "./lib/paths.mjs";
import { destructiveGuardDisabled } from "./lib/guard-state.mjs";

// Nodes whose `pass` is a claim that the code works: with an active task contract they need a passing,
// fresh verification gate, so a failed or stale required check cannot be waved through. They only READ the
// recorded results (the `test` node is where checks run); the final merge gate is required at submit-pr.
const GATED_NODES = new Set(["test", "verify", "review", "submit-pr"]);
const GATE_STAGE = { test: "per-head", verify: "per-head", review: "per-head", "submit-pr": "final" };
// Evidence of these nodes is a claim about specific code: it is bound to the code fingerprint it was recorded
// on, and evidence recorded on other code does not let the node pass.
const BOUND_NODES = new Set(["test", "verify", "review", "submit-pr"]);
// Only the lightweight path (low risk, few files) may skip ceremony, and only these nodes.
const LIGHTWEIGHT_SKIPPABLE = new Set(["challenge"]);
// A node that exhausted its attempts may get a fresh budget this many times, each with a recorded reason.
export const MAX_ATTEMPT_RESETS = 2;
// A back-edge gives the nodes it re-opens a fresh per-loop budget, so the lifetime total is bounded separately:
// a node may be entered at most this many times its budget over the run (times the resets it was given).
export const LIFETIME_FACTOR = 3;
// Review attempts follow the risk profile: the first review plus the review cycles the profile allows after it.
export const REVIEW_ATTEMPTS_BY_PROFILE = Object.freeze({ fast: 2, standard: 2, critical: 3 });

const CI_FILES = [".gitlab-ci.yml", "azure-pipelines.yml", "azure-pipelines.yaml", "bitbucket-pipelines.yml", "Jenkinsfile", ".travis.yml", ".drone.yml", "cloudbuild.yaml", "buildspec.yml", ".circleci/config.yml"];
const CI_DIRECTORIES = [".github/workflows", ".azure-pipelines", ".buildkite", ".woodpecker", ".gitea/workflows", ".forgejo/workflows"];

/** Whether the repository configures any CI pipeline, and what the adapter says about monitoring it. */
export function ciPolicy(root) {
  const monitor = loadConfig(root).ci?.monitor;
  const found = CI_FILES.filter((file) => existsSync(resolve(root, file)));
  for (const directory of CI_DIRECTORIES) {
    try {
      if (readdirSync(resolve(root, directory)).some((name) => /\.ya?ml$/i.test(name) || directory === ".buildkite")) found.push(directory);
    } catch {
      // not present
    }
  }
  return { monitor: ["off", "required"].includes(monitor) ? monitor : "auto", configured: found };
}

function currentFingerprint(cwd) {
  try {
    return codeFingerprint(findRoot(cwd)).fingerprint;
  } catch {
    return null; // unknown code state: evidence is recorded unbound and bound nodes treat it as unverifiable
  }
}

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

const REPEATED = new Set(["evidence"]);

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
      options[key] = REPEATED.has(key) ? [...(options[key] ?? []), value] : value;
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
  if (state.status !== "active") {
    const record = state.nodes[node];
    const exhausted = state.status === "blocked" && record && record.attempts >= record.maxAttempts;
    const left = MAX_ATTEMPT_RESETS - (record?.attemptResets?.length ?? 0);
    const hint = !exhausted ? "" : left > 0
      ? ` ${node} exhausted its ${record.maxAttempts} attempts: after changing the approach, resume with \`graph-state.mjs resume --reset-attempts ${node} --reason "..."\` (${left} reset(s) left), or replan.`
      : ` ${node} exhausted its attempts and its resets: replan or request human direction.`;
    throw new Error(`Workflow is ${state.status}, not active.${hint}`);
  }
  if (node !== state.currentNode) {
    throw new Error(`Cannot enter ${node}; current node is ${state.currentNode}.`);
  }
  if (["passed", "skipped"].includes(state.nodes[node].status)) {
    throw new Error(`${node} is already ${state.nodes[node].status}.`);
  }
}

// The attempt budget of a node: its contract's, except review, whose budget is the profile's.
export function nodeBudget(node, cwd = process.cwd()) {
  if (node !== "review") return NODE_CONTRACTS[node].maxAttempts;
  try {
    return REVIEW_ATTEMPTS_BY_PROFILE[loadContract(findRoot(cwd))?.risk?.profile] ?? NODE_CONTRACTS.review.maxAttempts;
  } catch {
    return NODE_CONTRACTS.review.maxAttempts;
  }
}

/** `startedAt` backdates the start to when the node's work began (see stepNode); it defaults to now. */
export function enterNode(node, cwd = process.cwd(), { startedAt = null } = {}) {
  const state = loadState(cwd);
  assertCanEnter(state, node);
  const record = state.nodes[node];
  record.maxAttempts = nodeBudget(node, cwd);
  const lifetimeLimit = record.maxAttempts * LIFETIME_FACTOR * (1 + (record.attemptResets?.length ?? 0));
  if ((record.lifetimeAttempts ?? record.attempts) >= lifetimeLimit) {
    state.status = "blocked";
    saveState(state, { type: "node.lifetime-exhausted", node, lifetimeAttempts: record.lifetimeAttempts }, cwd);
    const resets = record.attemptResets?.length ?? 0;
    throw new Error(`${node} was entered ${record.lifetimeAttempts} times in this run (limit ${lifetimeLimit}): the loops through it are not converging. ${resets < MAX_ATTEMPT_RESETS ? `After changing the approach, resume with \`graph-state.mjs resume --reset-attempts ${node} --reason "..."\` (${MAX_ATTEMPT_RESETS - resets} reset(s) left; each raises the limit by ${record.maxAttempts * LIFETIME_FACTOR}), or replan.` : "Its attempt resets are used up too: replan or request human direction."}`);
  }
  if (record.attempts >= record.maxAttempts) {
    state.status = "blocked";
    saveState(state, { type: "node.budget-exhausted", node }, cwd);
    const resets = record.attemptResets?.length ?? 0;
    throw new Error(`${node} exhausted its ${record.maxAttempts} attempts. ${resets < MAX_ATTEMPT_RESETS ? `After changing the approach, resume with \`graph-state.mjs resume --reset-attempts ${node} --reason "..."\` (${MAX_ATTEMPT_RESETS - resets} reset(s) left), or replan.` : "Its attempt resets are used up too: replan or request human direction."}`);
  }
  record.status = "running";
  record.attempts += 1;
  record.lifetimeAttempts = (record.lifetimeAttempts ?? record.attempts - 1) + 1;
  record.startedAt = startedAt ?? now();
  record.completedAt = null;
  return saveState(state, { type: "node.entered", node, attempt: record.attempts, lifetimeAttempt: record.lifetimeAttempts, ...(startedAt ? { startedAt } : {}) }, cwd);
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
    ...(BOUND_NODES.has(node) ? { fingerprint: evidence.fingerprint ?? currentFingerprint(cwd) } : {}),
  };
  state.nodes[node].evidence.push(entry);
  return saveState(state, { type: "evidence.recorded", node, evidence: entry }, cwd);
}

// Evidence invalidated by a back-edge was about code that has since changed; it never counts again.
function latestEvidence(state, node) {
  const latest = new Map();
  for (const item of state.nodes[node].evidence) if (!item.invalidated) latest.set(item.kind, item);
  return latest;
}

function missingEvidence(state, node, fingerprint = undefined) {
  const latest = latestEvidence(state, node);
  return NODE_CONTRACTS[node].evidence.filter((kind) => {
    const item = latest.get(kind);
    if (!item || item.result === "fail") return true;
    // Bound evidence recorded on other code is stale: a pass on old code proves nothing about this code.
    return fingerprint !== undefined && fingerprint !== null && item.fingerprint && item.fingerprint !== fingerprint;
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

// A back-edge sends the workflow to an earlier node because the code will change: every node from the destination
// through the failing node is pending again, and its evidence is kept for the record but marked invalidated so it
// can never satisfy the node after the fix. Required checks are re-proven by the registry, which re-runs only what
// the change made stale. Nodes in the range that had passed start a fresh per-loop attempt budget (their earlier
// attempts were not failures); the failing node keeps its count, so each loop stays bounded by its own budget, and
// lifetime counts bound the total.
function invalidateRange(state, fromNode, throughNode, cause) {
  const start = NODE_ORDER.indexOf(fromNode);
  const end = NODE_ORDER.indexOf(throughNode);
  if (start < 0 || end < start) return;
  const at = now();
  for (const name of NODE_ORDER.slice(start, end + 1)) {
    if (["passed", "skipped"].includes(state.nodes[name].status)) {
      state.nodes[name].lifetimeAttempts = state.nodes[name].lifetimeAttempts ?? state.nodes[name].attempts;
      state.nodes[name].attempts = 0;
    }
    state.nodes[name].status = "pending";
    state.nodes[name].startedAt = null;
    state.nodes[name].completedAt = null;
    state.nodes[name].outcome = null;
    for (const item of state.nodes[name].evidence) if (!item.invalidated) item.invalidated = { at, by: cause };
  }
}

function assertVerificationGate(node, cwd) {
  const root = findRoot(cwd);
  const contract = loadContract(root);
  // No contract (or a finished one): the original evidence rules apply. A blocked contract still enforces
  // the gate, otherwise exhausting a loop would unlock the very checks that were failing.
  if (!contract || !["active", "blocked"].includes(contract.status)) return;
  const gate = evaluateGate(root, { stage: GATE_STAGE[node] ?? "final" });
  if (gate.completionAllowed) return;
  const detail = gate.verdict === "error" ? `the verification gate could not run: ${gate.error}` : gate.reasons.slice(0, 5).join("; ");
  throw new Error(`${node} cannot pass: required verification is not satisfied (${gate.verdict}). ${detail}`);
}

// Why `node` may be skipped here, or null. Mandatory proof never depends on a skippable node: the registry
// gate still guards review and submit-pr, and required CI stays enforced by the provider.
function skipAllowance(node, cwd) {
  const root = findRoot(cwd);
  const contract = loadContract(root);
  if (LIGHTWEIGHT_SKIPPABLE.has(node)) return contract?.path === "lightweight" ? null : `${node} may be skipped only on a lightweight-path contract (low risk)`;
  if (node === "verify") {
    if (!contract || !["active", "blocked"].includes(contract.status)) return "verify may be skipped only under an active task contract, whose gate proves the criteria";
    const runtime = contract.criteria.filter((criterion) => criterion.runtime && !criterion.waived).map((criterion) => criterion.id);
    if (runtime.length) return `acceptance criteria ${runtime.join(", ")} need runtime verification`;
    const gate = evaluateGate(root, { stage: "per-head" });
    return gate.completionAllowed ? null : `the per-head verification gate is not passing (${gate.verdict}); verify cannot be skipped`;
  }
  if (node === "monitor-pipeline") {
    const ci = ciPolicy(root);
    if (ci.monitor === "required") return "the repository adapter requires CI monitoring (ci.monitor: required)";
    if (ci.monitor === "off" || !ci.configured.length) return null;
    return `CI is configured (${ci.configured.join(", ")}); monitor it, or set ci.monitor: "off" in the adapter if it is disabled`;
  }
  return `${node} cannot be skipped`;
}

export function skipNode(node, reason, cwd = process.cwd()) {
  const state = loadState(cwd);
  assertNode(node);
  assertCanEnter(state, node);
  if (!reason?.trim()) throw new Error("Skipping a node requires --reason.");
  const refusal = skipAllowance(node, cwd);
  if (refusal) throw new Error(`${node} cannot be skipped: ${refusal}.`);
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
    const fingerprint = BOUND_NODES.has(node) ? currentFingerprint(cwd) : undefined;
    const missing = missingEvidence(state, node, fingerprint);
    if (missing.length > 0) {
      const stale = missing.filter((kind) => latestEvidence(state, node).get(kind)?.result === "pass");
      throw new Error(`${node} cannot pass; missing evidence kinds: ${missing.join(", ")}${stale.length ? ` (${stale.join(", ")} was recorded on different code: re-verify and record it again)` : ""}`);
    }
    const currentFailures = [...latestEvidence(state, node).values()].filter((item) => item.result === "fail");
    if (currentFailures.length > 0) {
      throw new Error(`${node} cannot pass while its latest evidence still contains failures.`);
    }
    if (GATED_NODES.has(node)) assertVerificationGate(node, cwd);
    record.status = "passed";
    state.currentNode = nextNode(node);
    if (state.currentNode === "done") state.status = "completed";
    // Telemetry: a person must approve the plan from here, and the clock for that wait starts now.
    if (state.currentNode === "approve" && loadContract(findRoot(cwd))?.gates?.planApproval === "human") {
      state.waits = { ...(state.waits ?? {}), humanApprovalSince: now() };
      appendEvent(paths(cwd).events, { workflowId: state.workflowId, type: "wait.human.start", node: "approve", reason: "plan approval" });
    }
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
    if (destination !== node) invalidateRange(state, destination, node, `${node} ${outcome}${options.signature ? ` (${options.signature})` : ""}`);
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
  // With the destructive guard off nothing blocks a destructive command, so a high-risk plan needs a person.
  if (contract.risk?.tier === "high" && destructiveGuardDisabled()) {
    throw new Error("The destructive-command guard is switched off (DELIVERYIQ_DISABLE_DESTRUCTIVE_GUARD=1), so a high-risk plan cannot be approved automatically. Ask the user to approve it, or to turn the guard back on.");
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
  const since = state.waits?.humanApprovalSince;
  if (since) {
    appendEvent(paths(cwd).events, { workflowId: state.workflowId, type: "wait.human.end", node: "approve", waitedMs: Date.now() - Date.parse(since), mode: auto ? "auto" : "human" });
    state.waits.humanApprovalSince = null;
  }
  saveState(state, { type: "approval.recorded", by: by.trim(), summary: summary.trim(), mode: auto ? "auto" : "human" }, cwd);
  addEvidence("approve", { kind: "approval", summary: `${by.trim()}: ${summary.trim()}`, result: "pass" }, cwd);
  return completeNode("approve", "pass", {}, cwd);
}

// Resuming after an exhausted budget needs a new attempt budget for one node, a recorded reason, and is
// itself bounded: lifetime attempts are kept and each node may be reset at most MAX_ATTEMPT_RESETS times.
export function resume(cwd = process.cwd(), { resetAttempts = null, reason = null } = {}) {
  const state = loadState(cwd);
  if (state.status !== "blocked") throw new Error(`Workflow is ${state.status}; only blocked workflows can resume.`);
  let reset = null;
  if (resetAttempts) {
    assertNode(resetAttempts);
    if (!reason?.trim()) throw new Error("--reset-attempts needs --reason: say what changed since the attempts ran out.");
    const target = state.nodes[resetAttempts];
    target.attemptResets ??= [];
    if (target.attemptResets.length >= MAX_ATTEMPT_RESETS) {
      throw new Error(`${resetAttempts} was already reset ${target.attemptResets.length} times (limit ${MAX_ATTEMPT_RESETS}; ${target.lifetimeAttempts ?? target.attempts} attempts in total). Replan or ask the user for direction.`);
    }
    // A node stopped by its lifetime limit can be out of loops with attempts left in the current one.
    const lifetimeLimit = target.maxAttempts * LIFETIME_FACTOR * (1 + target.attemptResets.length);
    const lifetimeOut = (target.lifetimeAttempts ?? target.attempts) >= lifetimeLimit;
    if (!lifetimeOut && target.attempts < target.maxAttempts) throw new Error(`${resetAttempts} still has ${target.maxAttempts - target.attempts} attempt(s); resume without a reset.`);
    reset = { at: now(), reason: reason.trim().slice(0, 600), attemptsBefore: target.attempts, ...(lifetimeOut ? { lifetimeAttempts: target.lifetimeAttempts } : {}) };
    target.attemptResets.push(reset);
    target.lifetimeAttempts = target.lifetimeAttempts ?? target.attempts;
    target.attempts = 0;
    if (target.status === "blocked" || target.status === "failed") target.status = "pending";
    // The workflow continues at the node whose budget was renewed when it had been routed there.
    if (NODE_ORDER.indexOf(resetAttempts) <= NODE_ORDER.indexOf(state.currentNode) || state.currentNode === "done") state.currentNode = resetAttempts;
  }
  state.status = "active";
  const record = state.nodes[state.currentNode];
  if (record?.status === "blocked") record.status = "pending";
  return saveState(state, { type: "workflow.resumed", currentNode: state.currentNode, ...(reset ? { resetAttempts, reason: reset.reason } : {}) }, cwd);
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

// What a mutation changed, not the whole run: the state file holds the rest (`status` prints it).
export function receipt(state, node = null, command = null) {
  const record = node ? state.nodes[node] : null;
  return {
    workflowId: state.workflowId,
    status: state.status,
    currentNode: state.currentNode,
    ...(record ? { node, record: { status: record.status, attempts: record.attempts, maxAttempts: record.maxAttempts, evidence: record.evidence.length, ...(record.failureSignatures?.length ? { lastFailure: record.failureSignatures.at(-1) } : {}) } } : {}),
    ...(command === "approve" ? { approvals: state.approvals } : {}),
  };
}

/** Enter a node (unless it is already running), record its evidence and complete it: one call per node. */
export function stepNode(node, { evidence = [], outcome = "pass", signature = null } = {}, cwd = process.cwd()) {
  if (!evidence.length) throw new Error("step needs at least one --evidence <kind>=<summary>");
  // Nodes run one at a time, so a node step enters began its work when the workflow last changed (the previous
  // node's completion, an approval, a resume): timing it from this call would record its work as taking no time.
  const before = loadState(cwd);
  if (before.nodes[node]?.status !== "running") enterNode(node, cwd, { startedAt: before.updatedAt ?? null });
  const result = outcome === "pass" ? "pass" : "fail";
  for (const entry of evidence) {
    const split = entry.indexOf("=");
    if (split < 1) throw new Error(`--evidence takes <kind>=<summary>, got "${entry}"`);
    addEvidence(node, { kind: entry.slice(0, split), summary: entry.slice(split + 1), result }, cwd);
  }
  return completeNode(node, outcome, { signature }, cwd);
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
  graph-state.mjs step <node> --evidence <kind>=<summary> [--evidence ...] [--outcome <outcome>] [--signature <id>]
                                                (enter + evidence + complete in one call)
  graph-state.mjs approve --by <identity> --summary <text>
  graph-state.mjs approve --auto --reviewer <independent|local-fallback> --summary <text>
  graph-state.mjs skip <node> --reason <text>   (challenge on a lightweight path; verify without runtime criteria
                                                 and with a passing gate; monitor-pipeline without CI)
  graph-state.mjs pause [--reason <text>]
  graph-state.mjs resume [--reset-attempts <node> --reason <text>]   (at most ${MAX_ATTEMPT_RESETS} resets per node)
  graph-state.mjs status [--compact]
  graph-state.mjs validate
A change prints a receipt (status, current node, the changed node); add --full for the whole state.`);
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
    case "step":
      state = stepNode(positional[0], { evidence: options.evidence ?? [], outcome: typeof options.outcome === "string" ? options.outcome : "pass", signature: options.signature }, cwd);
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
      state = resume(cwd, { resetAttempts: typeof options["reset-attempts"] === "string" ? options["reset-attempts"] : null, reason: typeof options.reason === "string" ? options.reason : null });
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
  if (command === "status" || command === "validate" || options.full) printState(state, Boolean(options.compact));
  else console.log(JSON.stringify(receipt(state, ["init", "approve", "pause", "resume"].includes(command) ? (typeof options["reset-attempts"] === "string" ? options["reset-attempts"] : null) : positional[0], command)));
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
