import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  NODE_CONTRACTS,
  NODE_ORDER,
  addEvidence,
  approve,
  completeNode,
  enterNode,
  initialize,
  loadState,
  resume,
  runCli,
  stepNode,
  validateState,
} from "../scripts/graph-state.mjs";

function workspace() {
  return mkdtempSync(join(tmpdir(), "deliveryiq-state-"));
}

function passCurrent(cwd, node) {
  enterNode(node, cwd);
  for (const kind of NODE_CONTRACTS[node].evidence) {
    addEvidence(node, { kind, summary: `${kind} passed`, result: "pass" }, cwd);
  }
  completeNode(node, "pass", {}, cwd);
}

test("completes the full graph only with required evidence", () => {
  const cwd = workspace();
  initialize({ goal: "Ship feature", source: "org/repo#1", cwd });
  for (const node of NODE_ORDER) {
    if (node === "approve") {
      approve({ by: "Anjo", summary: "Approved test plan" }, cwd);
    } else {
      passCurrent(cwd, node);
    }
  }
  const state = loadState(cwd);
  assert.equal(state.status, "completed");
  assert.equal(state.currentNode, "done");
  assert.deepEqual(validateState(state), []);
  const ledger = readFileSync(join(cwd, ".claude", "deliveryiq", "events.jsonl"), "utf8").trim().split("\n");
  assert.ok(ledger.length >= NODE_ORDER.length * 3);
});

test("refuses to pass a node with missing evidence", () => {
  const cwd = workspace();
  initialize({ goal: "Analyze feature", cwd });
  enterNode("intake", cwd);
  assert.throws(() => completeNode("intake", "pass", {}, cwd), /missing evidence kinds: task/);
});

test("routes test failure back through implementation and invalidates downstream gates", () => {
  const cwd = workspace();
  initialize({ goal: "Fix bug", cwd });
  for (const node of ["intake", "analyze", "challenge", "plan"]) passCurrent(cwd, node);
  approve({ by: "Anjo", summary: "Approved" }, cwd);
  passCurrent(cwd, "implement");
  enterNode("test", cwd);
  addEvidence("test", { kind: "unit-test", summary: "One failure", result: "fail" }, cwd);
  completeNode("test", "fail-retryable", { signature: "unit:one" }, cwd);
  const state = loadState(cwd);
  assert.equal(state.currentNode, "implement");
  assert.equal(state.nodes.implement.status, "pending");
  assert.equal(state.nodes.test.status, "pending");
});

test("new passing evidence supersedes an earlier failure without deleting history", () => {
  const cwd = workspace();
  initialize({ goal: "Fix task intake", cwd });
  enterNode("intake", cwd);
  addEvidence("intake", { kind: "task", summary: "Malformed task", result: "fail" }, cwd);
  addEvidence("intake", { kind: "task", summary: "Normalized task", result: "pass" }, cwd);
  completeNode("intake", "pass", {}, cwd);
  const state = loadState(cwd);
  assert.equal(state.nodes.intake.evidence.length, 2);
  assert.equal(state.currentNode, "analyze");
});

function reachSubmitPr(cwd) {
  initialize({ goal: "Ship feature", cwd });
  for (const node of ["intake", "analyze", "challenge", "plan"]) passCurrent(cwd, node);
  approve({ by: "Anjo", summary: "Approved" }, cwd);
  for (const node of ["implement", "test", "verify", "review", "submit-pr"]) passCurrent(cwd, node);
}

test("a failed pipeline check routes back to implement and invalidates the PR", () => {
  const cwd = workspace();
  reachSubmitPr(cwd);
  enterNode("monitor-pipeline", cwd);
  addEvidence("monitor-pipeline", { kind: "pipeline", summary: "Required check failed", result: "fail" }, cwd);
  completeNode("monitor-pipeline", "fail-retryable", { signature: "ci:lint-failed" }, cwd);
  const state = loadState(cwd);
  assert.equal(state.currentNode, "implement");
  assert.equal(state.nodes["monitor-pipeline"].status, "pending");
  assert.equal(state.nodes["submit-pr"].status, "pending");
});

test("an actionable review comment routes back to implement", () => {
  const cwd = workspace();
  reachSubmitPr(cwd);
  passCurrent(cwd, "monitor-pipeline");
  enterNode("resolve-review-comments", cwd);
  addEvidence("resolve-review-comments", { kind: "review-comments", summary: "One actionable comment", result: "fail" }, cwd);
  completeNode("resolve-review-comments", "fail-retryable", { signature: "review:rename-variable" }, cwd);
  const state = loadState(cwd);
  assert.equal(state.currentNode, "implement");
  assert.equal(state.nodes["monitor-pipeline"].status, "pending");
});

test("a work-item update failure retries locally instead of reopening implementation", () => {
  const cwd = workspace();
  reachSubmitPr(cwd);
  passCurrent(cwd, "monitor-pipeline");
  passCurrent(cwd, "resolve-review-comments");
  enterNode("update-work-item", cwd);
  addEvidence("update-work-item", { kind: "work-item-update", summary: "Transient API error", result: "fail" }, cwd);
  completeNode("update-work-item", "fail-retryable", { signature: "ado:timeout" }, cwd);
  const state = loadState(cwd);
  assert.equal(state.currentNode, "update-work-item");
  assert.equal(state.nodes["submit-pr"].status, "passed");
});

test("stable repeated failure blocks the workflow", () => {
  const cwd = workspace();
  initialize({ goal: "Investigate", cwd });
  enterNode("intake", cwd);
  completeNode("intake", "fail-retryable", { signature: "github:timeout" }, cwd);
  enterNode("intake", cwd);
  completeNode("intake", "fail-retryable", { signature: "github:timeout" }, cwd);
  assert.equal(loadState(cwd).status, "blocked");
  resume(cwd);
  assert.equal(loadState(cwd).status, "active");
});

function failCurrent(cwd, node, signature) {
  enterNode(node, cwd);
  addEvidence(node, { kind: NODE_CONTRACTS[node].evidence[0], summary: `${node} failed`, result: "fail" }, cwd);
  completeNode(node, "fail-retryable", { signature }, cwd);
}

test("a review fix, a CI fix and a comment fix complete without an attempt reset", () => {
  const cwd = workspace();
  initialize({ goal: "Ship feature", cwd });
  for (const node of ["intake", "analyze", "challenge", "plan"]) passCurrent(cwd, node);
  approve({ by: "Anjo", summary: "Approved" }, cwd);
  for (const node of ["implement", "test", "verify"]) passCurrent(cwd, node);
  failCurrent(cwd, "review", "review:F1");
  for (const node of ["implement", "test", "verify", "review", "submit-pr"]) passCurrent(cwd, node);
  failCurrent(cwd, "monitor-pipeline", "ci:lint");
  for (const node of ["implement", "test", "verify", "review", "submit-pr", "monitor-pipeline"]) passCurrent(cwd, node);
  failCurrent(cwd, "resolve-review-comments", "comment:rename");
  for (const node of ["implement", "test", "verify", "review", "submit-pr", "monitor-pipeline", "resolve-review-comments", "update-work-item"]) passCurrent(cwd, node);
  const state = loadState(cwd);
  assert.equal(state.status, "completed");
  assert.equal(state.nodes.review.lifetimeAttempts, 4, "lifetime count keeps every entry");
});

test("the failing node keeps its count: repeated review failures still exhaust the review budget", () => {
  const cwd = workspace();
  initialize({ goal: "Ship feature", cwd });
  for (const node of ["intake", "analyze", "challenge", "plan"]) passCurrent(cwd, node);
  approve({ by: "Anjo", summary: "Approved" }, cwd);
  for (const node of ["implement", "test", "verify"]) passCurrent(cwd, node);
  failCurrent(cwd, "review", "review:F1");
  for (const node of ["implement", "test", "verify"]) passCurrent(cwd, node);
  failCurrent(cwd, "review", "review:F2");
  for (const node of ["implement", "test", "verify"]) passCurrent(cwd, node);
  assert.throws(() => enterNode("review", cwd), /exhausted its 2 attempts/);
});

test("a node stopped by its lifetime limit is renewed by an attempt reset, which raises the limit once", () => {
  const cwd = workspace();
  initialize({ goal: "Ship feature", cwd });
  for (const node of ["intake", "analyze", "challenge", "plan"]) passCurrent(cwd, node);
  approve({ by: "Anjo", summary: "Approved" }, cwd);
  // Each loop fails at a node with budget left, so only implement's lifetime count reaches its limit.
  const upTo = { test: [], verify: ["test"], review: ["test", "verify"], "monitor-pipeline": ["test", "verify", "review", "submit-pr"], "resolve-review-comments": ["test", "verify", "review", "submit-pr", "monitor-pipeline"] };
  let signature = 0;
  const loop = (failing) => {
    passCurrent(cwd, "implement");
    for (const node of upTo[failing]) passCurrent(cwd, node);
    failCurrent(cwd, failing, `${failing}:${++signature}`);
  };
  const nine = ["test", "test", "verify", "review", "monitor-pipeline", "monitor-pipeline", "resolve-review-comments", "resolve-review-comments", "test"];
  for (const failing of nine) loop(failing);
  assert.throws(() => enterNode("implement", cwd), /entered 9 times in this run \(limit 9\).*--reset-attempts implement/);
  assert.equal(loadState(cwd).nodes.implement.attempts, 0, "the per-loop budget is not what ran out");
  assert.throws(() => resume(cwd, { resetAttempts: "implement" }), /needs --reason/);
  resume(cwd, { resetAttempts: "implement", reason: "split the change: the loops kept failing on the same module" });
  const renewed = loadState(cwd);
  assert.equal(renewed.status, "active");
  assert.equal(renewed.nodes.implement.attemptResets.at(-1).lifetimeAttempts, 9);
  passCurrent(cwd, "implement");
  const after = loadState(cwd).nodes.implement;
  assert.equal(after.lifetimeAttempts, 10, "the lifetime count is kept; the limit is now 18");
  assert.equal(after.status, "passed");
});

test("step times a node from the previous graph event, so work done before the call is counted", async () => {
  const cwd = workspace();
  initialize({ goal: "Ship feature", cwd });
  stepNode("intake", { evidence: ["task=restated"] }, cwd);
  const intakeDone = loadState(cwd).updatedAt;
  await new Promise((resolve) => setTimeout(resolve, 250)); // the analysis happens here, before the call
  stepNode("analyze", { evidence: NODE_CONTRACTS.analyze.evidence.map((kind) => `${kind}=done`) }, cwd);
  const analyze = loadState(cwd).nodes.analyze;
  assert.equal(analyze.startedAt, intakeDone);
  assert.ok(Date.parse(analyze.completedAt) - Date.parse(analyze.startedAt) >= 200, "the work before the call is the node's time");
  const events = () => readFileSync(join(cwd, ".claude", "deliveryiq", "events.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(events().find((event) => event.type === "node.entered" && event.node === "analyze").startedAt, intakeDone);
  enterNode("challenge", cwd);
  assert.equal(events().filter((event) => event.type === "node.entered" && event.node === "challenge" && event.startedAt).length, 0, "enter is timed from its own call");
});

test("a mutation prints a receipt, not the whole run; step runs a node in one call", () => {
  const cwd = workspace();
  initialize({ goal: "Ship feature", cwd });
  const out = [];
  const log = console.log;
  console.log = (line) => out.push(line);
  try {
    assert.equal(runCli(["step", "intake", "--evidence", "task=the issue, restated", "--evidence", "notes=AC1 is testable"], cwd), 0);
    assert.equal(runCli(["enter", "analyze", "--full"], cwd), 0);
  } finally {
    console.log = log;
  }
  const stepped = JSON.parse(out[0]);
  assert.deepEqual([stepped.currentNode, stepped.node, stepped.record.status, stepped.record.evidence], ["analyze", "intake", "passed", 2]);
  assert.ok(out[0].length < 400, `receipt stays small (${out[0].length} bytes)`);
  assert.ok(JSON.parse(out[1]).nodes.intake.evidence.length === 2, "--full prints the whole state");
  assert.throws(() => stepNode("analyze", {}, cwd), /at least one --evidence/);
});
