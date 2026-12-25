import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";

import { evaluateVerifyStop, claimsCompletion, endsWithQuestion } from "../scripts/hook-verify-gate.mjs";
import { handleEvent } from "../scripts/lib/task-hook.mjs";
import { initContract, unblockContract } from "../scripts/task-contract.mjs";
import { executeCheck, registerCheck } from "../scripts/verification-registry.mjs";
import { loadContract, paths } from "../scripts/lib/task-store.mjs";
import { cleanup, edit, env, makeRepo } from "./task-fixture.mjs";

const task = { outcome: "Make the value file say ok", criteria: [{ id: "AC1", text: "value.txt reads ok", checks: ["unit"] }], likelyFiles: ["value.txt"] };
const claim = (root, text = "All done: the change is implemented and the tests pass.") => evaluateVerifyStop({ cwd: root, last_assistant_message: text }, root, { env });

function failingTask(verification = {}, extra = {}) {
  const root = makeRepo({ config: { version: 1, verification, ...extra } });
  registerCheck(root, { id: "unit", command: "node check.mjs" });
  initContract(task, root);
  edit(root, "src/app.mjs", "export const app = 0;\n"); // some work has been done since the contract began
  executeCheck(root, "unit", { env }); // value.txt is "bad", so this records a real failure
  return root;
}

test("completion claims are recognized; questions and progress notes are not claims", () => {
  assert.equal(claimsCompletion("The fix is done and tests pass."), true);
  assert.equal(claimsCompletion("Implemented the parser."), true);
  assert.equal(claimsCompletion("I am still reading the parser to understand it."), false);
  assert.equal(claimsCompletion("```\nall done\n```"), false);
  assert.equal(endsWithQuestion("Should the total include tax?"), true);
});

test("the stop gate lets routine stops through: no contract, a question, a progress note, a passing gate", () => {
  const bare = makeRepo();
  try {
    assert.equal(claim(bare), null, "no contract: not this hook's business");
  } finally {
    cleanup(bare);
  }
  const root = failingTask();
  try {
    assert.equal(claim(root, "Should the value be 'ok' or 'OK'?"), null);
    assert.equal(claim(root, "Reading the check script now."), null);
    edit(root, "value.txt", "ok");
    executeCheck(root, "unit", { env });
    assert.equal(claim(root), null, "verified work may stop");
  } finally {
    cleanup(root);
  }
});

test("a completion claim over a failing check is blocked with the evidence and the next step", () => {
  const root = failingTask();
  try {
    const out = claim(root);
    assert.equal(out.decision, "block");
    assert.match(out.reason, /unit: FAILED/);
    assert.match(out.reason, /verification-registry\.mjs.* run --required/);
    assert.match(out.reason, /do not skip, weaken or suppress/);
    assert.equal(loadContract(root).loop.repairBlocks, 1);
  } finally {
    cleanup(root);
  }
});

test("the repair loop stops at maxRepairAttempts, checkpoints, and marks the task blocked", () => {
  // Code changes between claims, so neither no-progress nor repetition is what ends the loop.
  const root = failingTask({ maxRepairAttempts: 2, maxNoProgress: 5, maxRepeatedFailures: 10 });
  try {
    assert.equal(claim(root).decision, "block");
    edit(root, "src/app.mjs", "export const app = 2;\n");
    assert.equal(claim(root).decision, "block");
    edit(root, "src/app.mjs", "export const app = 3;\n");
    const exhausted = claim(root);
    assert.equal(exhausted.decision, undefined, "the third claim is let through: the loop terminated");
    assert.match(exhausted.systemMessage, /repair loop[\s\S]*2 repair attempts/i);
    assert.match(exhausted.systemMessage, /unblock/);
    const contract = loadContract(root);
    assert.equal(contract.status, "blocked");
    assert.match(contract.blocker.reason, /repair loop is exhausted/);
    assert.ok(existsSync(paths(root).checkpoint), "a checkpoint was written on exit");
    // A blocked contract no longer traps further stops.
    assert.equal(claim(root), null);
  } finally {
    cleanup(root);
  }
});

test("the repair loop stops when claims arrive with no code change", () => {
  const root = failingTask({ maxRepairAttempts: 9, maxNoProgress: 2, maxRepeatedFailures: 10 });
  try {
    assert.equal(claim(root).decision, "block");
    assert.equal(claim(root).decision, "block"); // noProgress = 1
    const out = claim(root); // noProgress = 2 -> exhausted
    assert.equal(out.decision, undefined);
    assert.match(out.systemMessage, /no code change/);
    assert.equal(loadContract(root).status, "blocked");
  } finally {
    cleanup(root);
  }
});

test("the repair loop stops when the same failure repeats", () => {
  const root = failingTask({ maxRepairAttempts: 9, maxNoProgress: 9, maxRepeatedFailures: 2 });
  try {
    assert.equal(claim(root).decision, "block");
    edit(root, "src/app.mjs", "export const app = 2;\n");
    executeCheck(root, "unit", { env }); // fails again with the same signature
    const out = claim(root);
    assert.equal(out.decision, undefined);
    assert.match(out.systemMessage, /same verification failure repeated 2 times/);
  } finally {
    cleanup(root);
  }
});

test("a blocking gate has a documented recovery: unblock resets the counters; the gate can be disabled", () => {
  const root = failingTask({ maxRepairAttempts: 1, maxNoProgress: 9, maxRepeatedFailures: 9 });
  try {
    claim(root);
    claim(root);
    assert.equal(loadContract(root).status, "blocked");
    const contract = unblockContract(root);
    assert.equal(contract.status, "active");
    assert.deepEqual(contract.loop, { repairBlocks: 0, noProgress: 0, repeatedFailures: 0, lastFingerprint: null, lastSignature: null });
    assert.equal(claim(root).decision, "block");
    assert.equal(evaluateVerifyStop({ cwd: root, last_assistant_message: "done" }, root, { env: { ...env, DELIVERYIQ_NO_VERIFY_GATE: "1" } }), null);
  } finally {
    cleanup(root);
  }
  const off = failingTask({ gateOnStop: false });
  try {
    assert.equal(claim(off), null);
  } finally {
    cleanup(off);
  }
});

test("a broken gate says so instead of reporting success", () => {
  const root = failingTask();
  try {
    edit(root, ".claude/deliveryiq/verification/registry.json", "{ broken");
    const out = claim(root);
    assert.equal(out.decision, undefined);
    assert.match(out.systemMessage, /could not run[\s\S]*NOT verified/);
  } finally {
    cleanup(root);
  }
});

test("exploration is bounded by configuration and ends with a prompt to record uncertainty", () => {
  const root = makeRepo({ config: { version: 1, exploration: { maxFiles: 5, maxSearches: 5 } } });
  try {
    initContract(task, root);
    const read = (name) => handleEvent({ hook_event_name: "PostToolUse", tool_name: "Read", tool_input: { file_path: `${root}/${name}` } }, root, { env });
    for (const name of ["a", "b", "c", "d"]) assert.equal(read(name), null);
    const reached = read("e");
    assert.match(reached.json.hookSpecificOutput.additionalContext, /Exploration budget reached \(5 files/);
    assert.match(reached.json.hookSpecificOutput.additionalContext, /unresolved/);
    assert.equal(read("f"), null, "the notice is given once, not on every call");
    assert.equal(loadContract(root).exploration.reads.length, 6);
  } finally {
    cleanup(root);
  }
});

test("scope drift is reported, and past the limit a checkpoint and a fresh context are recommended", () => {
  const root = makeRepo({ config: { version: 1, loops: { driftLimit: 2 } } });
  try {
    initContract(task, root);
    const editFile = (file) => handleEvent({ hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: { file_path: `${root}/${file}` } }, root, { env });
    assert.equal(editFile("value.txt"), null, "inside the contract's files");
    assert.equal(editFile("tests/value.test.mjs"), null, "tests next to the change are never drift");
    assert.match(editFile("docs/a.md").json.hookSpecificOutput.additionalContext, /outside the task contract/);
    const second = editFile("docs/b.md").json.hookSpecificOutput.additionalContext;
    assert.match(second, /Scope drift threshold reached/);
    assert.match(second, /cannot clear the context itself/);
    assert.ok(existsSync(paths(root).checkpoint));
  } finally {
    cleanup(root);
  }
});

test("the same command failing repeatedly stops being retried", () => {
  const root = makeRepo({ config: { version: 1, loops: { identicalAttemptLimit: 3 } } });
  try {
    initContract(task, root);
    const fail = () => handleEvent({ hook_event_name: "PostToolUseFailure", tool_name: "Bash", tool_input: { command: "npm test" } }, root, { env });
    assert.equal(fail(), null);
    assert.equal(fail(), null);
    const third = fail().json.hookSpecificOutput.additionalContext;
    assert.match(third, /failed 3 times/);
    assert.match(third, /different hypothesis/);
  } finally {
    cleanup(root);
  }
});

test("task-state hooks do nothing without a contract", () => {
  const root = makeRepo();
  try {
    for (const event of ["PreCompact", "SessionStart", "PostToolUse", "PostToolUseFailure"]) {
      assert.equal(handleEvent({ hook_event_name: event, tool_name: "Read", tool_input: {} }, root, { env }), null);
    }
  } finally {
    cleanup(root);
  }
});

test("the Stop gate judges a claim at the graph's stage: per-head before submit-pr, final from submit-pr on", async () => {
  const { NODE_CONTRACTS, addEvidence, approve, completeNode, enterNode, initialize, skipNode } = await import("../scripts/graph-state.mjs");
  const root = makeRepo({ value: "ok", config: { version: 1, qualityGates: { required: [{ id: "merge-gate", command: "node check.mjs", final: true }] } } });
  try {
    registerCheck(root, { id: "unit", command: "node check.mjs" });
    initContract(task, root);
    initialize({ goal: "Stage test", cwd: root });
    const pass = (node) => {
      enterNode(node, root);
      for (const kind of NODE_CONTRACTS[node].evidence) addEvidence(node, { kind, summary: `${kind} ok`, result: "pass" }, root);
      completeNode(node, "pass", {}, root);
    };
    for (const node of ["intake", "analyze", "challenge", "plan"]) pass(node);
    approve({ by: "user", summary: "ok" }, root);
    edit(root, "src/app.mjs", "export const app = 2;\n");
    pass("implement");
    executeCheck(root, "unit", { env });
    pass("test");
    skipNode("verify", "no runtime criterion", root);
    assert.equal(claim(root, "Implemented the change and the unit tests pass."), null, "per-head passes at review: no early merge gate");
    pass("review");
    const blocked = claim(root, "Implemented the change and the unit tests pass.");
    assert.equal(blocked?.decision, "block");
    assert.match(blocked.reason, /merge-gate/);
    assert.match(blocked.reason, /run --required --final/);
  } finally {
    cleanup(root);
  }
});
