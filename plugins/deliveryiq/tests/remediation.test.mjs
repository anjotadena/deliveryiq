// Regression tests for the delivery performance remediation (audit 2026-12-12): one test per corrected defect
// or new guarantee. Each name states the behavior it protects.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

import { NODE_CONTRACTS, MAX_ATTEMPT_RESETS, REVIEW_ATTEMPTS_BY_PROFILE, nodeBudget, addEvidence, completeNode, enterNode, initialize, loadState, resume, skipNode } from "../scripts/graph-state.mjs";
import { ALWAYS_INPUTS, activeRun, checkDefinitions, evaluateGate, executeCheck, planRequiredRun, registerCheck, requiredCheckIds } from "../scripts/verification-registry.mjs";
import { acquireHeavySlot, heavySettings, lockStatus, staleReason, TOKEN_VARIABLE } from "../scripts/lib/heavy-lock.mjs";
import { matchesAny } from "../scripts/lib/glob-match.mjs";
import { claimsCompletion, evaluateVerifyStop, failClosed, yieldsWhileWaiting } from "../scripts/hook-verify-gate.mjs";
import { evaluateStop } from "../scripts/hook-stop-gate.mjs";
import { handleEvent, relativePath } from "../scripts/lib/task-hook.mjs";
import { contractRoot, worthHandling } from "../scripts/hook-task-state.mjs";
import { classifyDiff, classifyRisk, completeContract, deriveGates, grantStanding, initContract, reassessRisk, recordReview, refreshStanding } from "../scripts/task-contract.mjs";
import { limitsFor, loadContract, paths } from "../scripts/lib/task-store.mjs";
import { MAX_WORKER_ATTEMPTS, initRun, initWorker, completeWorker, startWorker } from "../scripts/completion-state.mjs";
import { describe as describeEvent, since } from "../scripts/delivery-events.mjs";
import { deliveryMetrics } from "../scripts/delivery-metrics.mjs";
import { writeMarker } from "../scripts/lib/workspace-marker.mjs";
import { cleanup, edit, env, git, makeRepo, scripts, withMode } from "./task-fixture.mjs";

const scratch = () => mkdtempSync(join(tmpdir(), "deliveryiq-remediation-"));
const passNode = (cwd, node) => {
  enterNode(node, cwd);
  for (const kind of NODE_CONTRACTS[node].evidence) addEvidence(node, { kind, summary: `${kind} ok`, result: "pass" }, cwd);
  completeNode(node, "pass", {}, cwd);
};
const toImplement = (cwd) => {
  for (const node of ["intake", "analyze", "challenge", "plan"]) passNode(cwd, node);
  enterNode("approve", cwd);
  addEvidence("approve", { kind: "approval", summary: "ok", result: "pass" }, cwd);
  completeNode("approve", "pass", {}, cwd);
};

// ---------------------------------------------------------------------------------------------
// P0: graph state

test("a back-edge invalidates downstream evidence, so pre-fix evidence never satisfies the node after the fix", () => {
  const cwd = scratch();
  try {
    initialize({ goal: "Fix it", cwd });
    toImplement(cwd);
    passNode(cwd, "implement");
    enterNode("test", cwd);
    for (const kind of NODE_CONTRACTS.test.evidence) addEvidence("test", { kind, summary: "pre-fix pass", result: "pass" }, cwd);
    completeNode("test", "pass", {}, cwd);
    enterNode("verify", cwd);
    completeNode("verify", "fail-retryable", { signature: "AC1:wrong" }, cwd);
    assert.equal(loadState(cwd).currentNode, "implement");
    passNode(cwd, "implement");
    enterNode("test", cwd);
    assert.throws(() => completeNode("test", "pass", {}, cwd), /missing evidence kinds: unit-test, integration-test/);
    const stale = loadState(cwd).nodes.test.evidence;
    assert.ok(stale.every((item) => item.invalidated?.by.startsWith("verify fail-retryable")), "kept for the record, marked invalidated");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("evidence of a bound node is tied to the code it was recorded on", () => {
  const cwd = scratch();
  try {
    writeFileSync(join(cwd, "a.txt"), "one");
    initialize({ goal: "Bind", cwd });
    toImplement(cwd);
    passNode(cwd, "implement");
    enterNode("test", cwd);
    for (const kind of NODE_CONTRACTS.test.evidence) addEvidence("test", { kind, summary: "pass", result: "pass" }, cwd);
    writeFileSync(join(cwd, "a.txt"), "two");
    assert.throws(() => completeNode("test", "pass", {}, cwd), /recorded on different code/);
    for (const kind of NODE_CONTRACTS.test.evidence) addEvidence("test", { kind, summary: "pass again", result: "pass" }, cwd);
    assert.equal(completeNode("test", "pass", {}, cwd).currentNode, "verify");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("an exhausted node resumes only with a reason, keeps lifetime attempts, and resets are bounded", () => {
  const cwd = scratch();
  try {
    initialize({ goal: "Exhaust", cwd });
    for (let attempt = 0; attempt < NODE_CONTRACTS.intake.maxAttempts; attempt += 1) {
      enterNode("intake", cwd);
      completeNode("intake", "fail-retryable", { signature: `s${attempt}` }, cwd);
    }
    assert.throws(() => enterNode("intake", cwd), /resume --reset-attempts intake/);
    assert.equal(loadState(cwd).status, "blocked");
    assert.throws(() => resume(cwd, { resetAttempts: "intake" }), /needs --reason/);
    for (let reset = 1; reset <= MAX_ATTEMPT_RESETS; reset += 1) {
      resume(cwd, { resetAttempts: "intake", reason: `new approach ${reset}` });
      for (let attempt = 0; attempt < NODE_CONTRACTS.intake.maxAttempts; attempt += 1) {
        enterNode("intake", cwd);
        completeNode("intake", "fail-retryable", { signature: `r${reset}-${attempt}` }, cwd);
      }
      assert.throws(() => enterNode("intake", cwd), /exhausted/);
    }
    const record = loadState(cwd).nodes.intake;
    assert.equal(record.lifetimeAttempts, NODE_CONTRACTS.intake.maxAttempts * (MAX_ATTEMPT_RESETS + 1));
    assert.throws(() => resume(cwd, { resetAttempts: "intake", reason: "once more" }), /already reset 2 times/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("monitor-pipeline is skippable without CI or when the adapter turns monitoring off, never when CI exists", () => {
  const root = makeRepo();
  try {
    initialize({ goal: "No CI", cwd: root });
    const state = loadState(root);
    state.currentNode = "monitor-pipeline";
    writeFileSync(join(root, ".claude", "deliveryiq", "state.json"), JSON.stringify(state));
    mkdirSync(join(root, ".github", "workflows"), { recursive: true });
    writeFileSync(join(root, ".github", "workflows", "ci.yml"), "on: push\n");
    assert.throws(() => skipNode("monitor-pipeline", "no CI", root), /CI is configured/);
    writeFileSync(join(root, ".claude", "deliveryiq.json"), JSON.stringify({ version: 1, ci: { monitor: "off" } }));
    assert.equal(skipNode("monitor-pipeline", "CI is disabled in this repository", root).currentNode, "resolve-review-comments");
  } finally {
    cleanup(root);
  }
});

test("verify cannot be skipped while a criterion needs runtime verification", () => {
  const root = makeRepo({ value: "ok" });
  try {
    registerCheck(root, { id: "unit", command: "node check.mjs" });
    initContract({ outcome: "Value ok", criteria: [{ id: "AC1", text: "shows ok in the app", checks: ["unit"], runtime: true }] }, root);
    initialize({ goal: "Runtime", cwd: root });
    const state = loadState(root);
    state.currentNode = "verify";
    writeFileSync(join(root, ".claude", "deliveryiq", "state.json"), JSON.stringify(state));
    executeCheck(root, "unit", { env });
    assert.throws(() => skipNode("verify", "covered by checks", root), /AC1 need runtime verification/);
  } finally {
    cleanup(root);
  }
});

// ---------------------------------------------------------------------------------------------
// P1: freshness-aware validation

test("lockfile inputs are exact names: an ordinary source file containing 'lock' does not stale every check", () => {
  assert.equal(matchesAny(ALWAYS_INPUTS, "src/Booking/CreateRoomBlockCommand.cs"), false);
  assert.equal(matchesAny(ALWAYS_INPUTS, "src/Clock.ts"), false);
  for (const file of ["package-lock.json", "apps/web/pnpm-lock.yaml", "src/Api/packages.lock.json", "Cargo.lock", "go.sum", "yarn.lock", "global.json", ".nvmrc"]) assert.equal(matchesAny(ALWAYS_INPUTS, file), true, file);
});

test("the test node reuses a required check a builder ran by its id, never a focused check in its place", () => {
  const root = makeRepo({ value: "ok", extra: { "package.json": JSON.stringify({ name: "x", scripts: { test: "node check.mjs" } }), "focused.mjs": "console.log('focused ok');\n" } });
  try {
    initContract({ outcome: "Change app", criteria: [{ id: "AC1", text: "ok", checks: ["test"] }], likelyFiles: ["src/app.mjs"] }, root);
    edit(root, "src/app.mjs", "export const app = 2;\n");
    registerCheck(root, { id: "focused-app", command: "node focused.mjs", inputs: "src/**" });
    executeCheck(root, "focused-app", { env });
    let plan = planRequiredRun(root, { env });
    assert.deepEqual([plan.run, plan.reused.map((item) => item.id)], [["test"], []], "a focused check is not the required one");
    executeCheck(root, "test", { env });
    plan = planRequiredRun(root, { env });
    assert.deepEqual([plan.run, plan.reused.map((item) => item.id)], [[], ["test"]], "the builder ran the required id: nothing runs twice");
  } finally {
    cleanup(root);
  }
});

test("run --required re-runs only missing, stale or failing checks; --all forces; a changed command stales its result", () => {
  const root = makeRepo({ value: "ok", extra: { "docs/readme.md": "x\n" } });
  try {
    registerCheck(root, { id: "unit", command: "node check.mjs", inputs: "value.txt,check.mjs" });
    registerCheck(root, { id: "whole", command: "node check.mjs" });
    initContract({ outcome: "Value ok", criteria: [{ id: "AC1", text: "ok", checks: ["unit", "whole"] }] }, root);
    let plan = planRequiredRun(root);
    assert.deepEqual(plan.run.sort(), ["unit", "whole"]);
    for (const id of plan.run) executeCheck(root, id, { env });
    plan = planRequiredRun(root);
    assert.deepEqual(plan.run, [], "fresh passing results are reused");
    assert.deepEqual(plan.reused.map((item) => item.id).sort(), ["unit", "whole"]);
    assert.deepEqual(planRequiredRun(root, { all: true }).run.sort(), ["unit", "whole"]);

    edit(root, "docs/readme.md", "changed\n");
    plan = planRequiredRun(root);
    assert.deepEqual(plan.run, ["whole"], "only the check without declared inputs is stale after an unrelated edit");
    assert.equal(plan.reused[0].freshBy, "declared-inputs");

    const registry = JSON.parse(readFileSync(paths(root).registry, "utf8"));
    registry.checks.unit.command = "node check.mjs --strict";
    writeFileSync(paths(root).registry, JSON.stringify(registry));
    assert.ok(planRequiredRun(root).run.includes("unit"), "a different command is a different proof");

    const out = spawnSync(process.execPath, [join(scripts, "verification-registry.mjs"), "run", "--required"], { cwd: root, encoding: "utf8", env });
    assert.equal(out.status, 0, out.stderr);
    const statuses = Object.fromEntries(JSON.parse(out.stdout).map((item) => [item.id, item.status]));
    assert.deepEqual(statuses, { unit: "passed", whole: "passed" });
    const again = JSON.parse(spawnSync(process.execPath, [join(scripts, "verification-registry.mjs"), "run", "--required"], { cwd: root, encoding: "utf8", env }).stdout);
    assert.deepEqual(again.map((item) => item.status), ["reused", "reused"]);
    assert.equal(activeRun(root), null, "the run lease is released");
  } finally {
    cleanup(root);
  }
});

test("a failed result is never reused, even on unchanged code", () => {
  const root = makeRepo({ value: "bad" });
  try {
    registerCheck(root, { id: "unit", command: "node check.mjs" });
    initContract({ outcome: "Value ok", criteria: [{ id: "AC1", text: "ok", checks: ["unit"] }] }, root);
    executeCheck(root, "unit", { env });
    assert.deepEqual(planRequiredRun(root).run, ["unit"]);
  } finally {
    cleanup(root);
  }
});

test("the final merge gate is required once on the final head, not on every intermediate head", () => {
  const root = makeRepo({ value: "ok", config: { version: 1, qualityGates: { required: [{ id: "unit", command: "node check.mjs", source: "check.mjs" }, { id: "pre-merge", command: "node check.mjs", source: "check.mjs", final: true }] } } });
  try {
    initContract({ outcome: "Value ok", criteria: [{ id: "AC1", text: "ok", checks: ["unit"] }] }, root);
    const defs = checkDefinitions(root);
    assert.deepEqual(requiredCheckIds(root, loadContract(root), defs, { stage: "per-head" }).sort(), ["unit"]);
    assert.deepEqual(requiredCheckIds(root, loadContract(root), defs, { stage: "final" }).sort(), ["pre-merge", "unit"]);
    executeCheck(root, "unit", { env });
    assert.equal(evaluateGate(root, { env, stage: "per-head" }).verdict, "pass");
    assert.equal(evaluateGate(root, { env, stage: "final" }).verdict, "fail");
    executeCheck(root, "pre-merge", { env });
    const gate = evaluateGate(root, { env, stage: "final" });
    assert.equal(gate.verdict, "pass");
    assert.equal(evaluateGate(root, { env, stage: "final" }).cached, true, "an unchanged question is answered from the cached verdict");
  } finally {
    cleanup(root);
  }
});

test("a check without inputs inherits the inputs of the acceptance criteria mapped to it", () => {
  const root = makeRepo({ value: "ok" });
  try {
    registerCheck(root, { id: "unit", command: "node check.mjs" });
    initContract({ outcome: "Value ok", criteria: [{ id: "AC1", text: "ok", checks: ["unit"], inputs: ["value.txt"] }] }, root);
    assert.deepEqual(checkDefinitions(root).get("unit").inputs, ["value.txt"]);
    executeCheck(root, "unit", { env });
    edit(root, "src/app.mjs", "export const app = 3;\n");
    assert.deepEqual(planRequiredRun(root).run, []);
    edit(root, "value.txt", "ok\n");
    assert.deepEqual(planRequiredRun(root).run, ["unit"]);
  } finally {
    cleanup(root);
  }
});

// ---------------------------------------------------------------------------------------------
// P1: machine-wide heavy-job lock

test("the heavy-job lock is atomic, bounded, re-entrant and recovers a dead holder", () => {
  const directory = scratch();
  const lockEnv = { ...process.env, DELIVERYIQ_HEAVY_LOCK_DIR: directory };
  delete lockEnv[TOKEN_VARIABLE];
  const settings = { ...heavySettings({ heavyJobs: { maxConcurrent: 1 } }, lockEnv) };
  try {
    const first = acquireHeavySlot({ label: "gate", settings, env: lockEnv });
    assert.equal(first.acquired, true);
    const started = Date.now();
    const second = acquireHeavySlot({ label: "build", settings, env: lockEnv, waitSeconds: 1 });
    assert.equal(second.acquired, false, "no second heavy job while the only slot is held");
    assert.ok(Date.now() - started < 5000, "the wait is bounded");
    assert.equal(second.holders[0].label, "gate");
    const nested = acquireHeavySlot({ settings, env: { ...lockEnv, [TOKEN_VARIABLE]: first.token } });
    assert.equal(nested.nested, true, "a child of the holder does not deadlock on its parent's slot");
    first.release();
    assert.equal(lockStatus(lockEnv).holders.length, 0, "released on completion");

    mkdirSync(join(directory, "slot-0"));
    writeFileSync(join(directory, "slot-0", "holder.json"), JSON.stringify({ label: "crashed", host: (await_hostname()), pid: 2 ** 22 + 12345, expiresAt: new Date(Date.now() + 3_600_000).toISOString() }));
    assert.equal(staleReason(JSON.parse(readFileSync(join(directory, "slot-0", "holder.json"), "utf8"))), "holder process ended");
    const third = acquireHeavySlot({ label: "after crash", settings, env: lockEnv, waitSeconds: 5 });
    assert.equal(third.acquired, true, "a dead holder's slot is reclaimed");
    third.release();
    assert.equal(staleReason({ host: "elsewhere", pid: 1, expiresAt: new Date(Date.now() - 1000).toISOString() }), "lease expired");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

function await_hostname() {
  return spawnSync(process.execPath, ["-e", "console.log(require('os').hostname())"], { encoding: "utf8" }).stdout.trim();
}

test("heavy-job.mjs runs a command under the lock and refuses to run while the lock stays busy", () => {
  const directory = scratch();
  const lockEnv = { ...env, DELIVERYIQ_HEAVY_LOCK_DIR: directory };
  try {
    const ok = spawnSync(process.execPath, [join(scripts, "heavy-job.mjs"), "run", "--label", "probe", "--", process.execPath, "-e", "process.exit(process.env.DELIVERYIQ_HEAVY_LOCK_TOKEN ? 0 : 3)"], { encoding: "utf8", env: lockEnv });
    assert.equal(ok.status, 0, "the child sees the lock token, so nested heavy jobs do not take a second slot");
    const held = acquireHeavySlot({ label: "gate", settings: heavySettings({ heavyJobs: { maxConcurrent: 1 } }, lockEnv), env: lockEnv });
    const config = scratch();
    mkdirSync(join(config, ".claude"), { recursive: true });
    writeFileSync(join(config, ".claude", "deliveryiq.json"), JSON.stringify({ version: 1, heavyJobs: { maxConcurrent: 1 } }));
    const busy = spawnSync(process.execPath, [join(scripts, "heavy-job.mjs"), "run", "--wait", "0", "--", process.execPath, "-e", "0"], { cwd: config, encoding: "utf8", env: lockEnv });
    held.release();
    rmSync(config, { recursive: true, force: true });
    assert.equal(busy.status, 75);
    assert.match(busy.stderr, /stayed busy.*gate/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// P0: Stop gates

test("waiting for a job is not a completion claim, and a tracked run is never judged as passing", () => {
  assert.equal(yieldsWhileWaiting("Implemented the fix. The full suite is running in the background; I will report when it finishes."), true);
  assert.equal(yieldsWhileWaiting("Waiting for the gate to complete."), true);
  assert.equal(yieldsWhileWaiting("Done: all checks pass."), false);
  assert.equal(claimsCompletion("Done: all checks pass."), true);

  const root = makeRepo({ value: "bad" });
  try {
    registerCheck(root, { id: "unit", command: "node check.mjs" });
    initContract({ outcome: "Value ok", criteria: [{ id: "AC1", text: "ok", checks: ["unit"] }] }, root);
    edit(root, "value.txt", "ok");
    const claim = { cwd: root, last_assistant_message: "Done, all checks pass." };
    assert.equal(evaluateVerifyStop(claim, root, { env }).decision, "block", "unverified claim is blocked");
    writeFileSync(join(root, ".claude", "deliveryiq", "verification", "running.json"), JSON.stringify({ pid: process.pid, host: await_hostname(), ids: ["unit"], startedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString() }));
    const waiting = evaluateVerifyStop(claim, root, { env });
    assert.equal(waiting.decision, undefined, "a session may wait for its tracked run");
    assert.match(waiting.systemMessage, /NOT verified/);
  } finally {
    cleanup(root);
  }
});

test("a Stop gate that cannot finish in time fails closed, bounded by the repair limit", () => {
  const root = makeRepo({ value: "ok" });
  try {
    initContract({ outcome: "Value ok", criteria: [{ id: "AC1", text: "ok", checks: [], waived: "n/a" }] }, root);
    const limits = limitsFor(root);
    for (let block = 1; block <= limits.maxRepairAttempts; block += 1) assert.equal(failClosed(root, limits, "over 40s").decision, "block");
    const last = failClosed(root, limits, "over 40s");
    assert.equal(last.decision, undefined, "never traps the session");
    assert.match(last.systemMessage, /NOT verified/);
    assert.equal(loadContract(root).status, "blocked");
  } finally {
    cleanup(root);
  }
});

test("auto-continue allows 5 nudges per milestone and never nudges while a tracked run is in progress", () => {
  const cwd = scratch();
  const counters = scratch();
  try {
    initialize({ goal: "Keep going", cwd });
    const transcript = join(cwd, "t.jsonl");
    writeFileSync(transcript, `${JSON.stringify({ type: "user", timestamp: new Date(Date.now() - 60_000).toISOString() })}\n${JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Working on it." }] } })}\n`);
    const options = { env: {}, stateDirectory: counters };
    const statePath = join(cwd, ".claude", "deliveryiq", "state.json");
    const touch = () => writeFileSync(statePath, readFileSync(statePath));
    let nudges = 0;
    for (let index = 0; index < 8; index += 1) {
      touch();
      if (evaluateStop({ cwd, transcript_path: transcript, session_id: "s" }, cwd, options)) nudges += 1;
    }
    assert.equal(nudges, 5);
    passNode(cwd, "intake"); // a milestone renews the budget
    assert.ok(evaluateStop({ cwd, transcript_path: transcript, session_id: "s" }, cwd, options));
    mkdirSync(join(cwd, ".claude", "deliveryiq", "verification"), { recursive: true });
    writeFileSync(join(cwd, ".claude", "deliveryiq", "verification", "running.json"), JSON.stringify({ pid: process.pid, host: await_hostname(), expiresAt: new Date(Date.now() + 600_000).toISOString() }));
    passNode(cwd, "analyze");
    assert.equal(evaluateStop({ cwd, transcript_path: transcript, session_id: "s" }, cwd, options), null);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
    rmSync(counters, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// P0: scope drift and task-state hooks

test("scope drift ignores files outside the repository and never touches an inactive contract", () => {
  const root = makeRepo();
  const outside = scratch();
  try {
    initContract({ outcome: "Edit app", likelyFiles: ["src/app.mjs"] }, root);
    assert.equal(relativePath(root, join(outside, "notes.md")), null);
    assert.equal(relativePath(root, join(root, "src", "other.mjs")), "src/other.mjs");
    const before = readFileSync(paths(root).contract, "utf8");
    assert.equal(handleEvent({ cwd: root, hook_event_name: "PostToolUse", tool_name: "Write", tool_input: { file_path: join(outside, "scratch.md") } }, root), null);
    assert.equal(handleEvent({ cwd: root, hook_event_name: "PostToolUse", tool_name: "Read", tool_input: { file_path: join(outside, "scratch.md") } }, root), null);
    assert.equal(readFileSync(paths(root).contract, "utf8"), before, "the contract was not rewritten");
    handleEvent({ cwd: root, hook_event_name: "PostToolUse", tool_name: "Write", tool_input: { file_path: join(root, "src", "other.mjs") } }, root);
    assert.deepEqual(loadContract(root).drift.paths, ["src/other.mjs"]);

    const contract = loadContract(root);
    contract.status = "delivered";
    writeFileSync(paths(root).contract, JSON.stringify(contract));
    const delivered = readFileSync(paths(root).contract, "utf8");
    assert.equal(worthHandling({ hook_event_name: "PostToolUse", tool_name: "Write" }, root), false, "no module load for a finished task");
    handleEvent({ cwd: root, hook_event_name: "PostToolUse", tool_name: "Write", tool_input: { file_path: join(root, "src", "third.mjs") } }, root);
    assert.equal(readFileSync(paths(root).contract, "utf8"), delivered);
  } finally {
    cleanup(root);
    rmSync(outside, { recursive: true, force: true });
  }
});

test("the task-state hook finds the owning contract from inside a DeliveryIQ batch worktree", () => {
  const root = makeRepo();
  const place = join(scratch(), "wt");
  try {
    initContract({ outcome: "Edit app", likelyFiles: ["src/app.mjs"] }, root);
    git(root, "worktree", "add", "-q", "-b", "wt", place);
    assert.equal(contractRoot(place), null, "an unmarked worktree is not ours");
    writeMarker(place, { stateRoot: root, role: "batch" });
    assert.equal(contractRoot(join(place, "src")), root);
  } finally {
    cleanup(root);
  }
});

// ---------------------------------------------------------------------------------------------
// P1: risk classification and standing authorization

test("risk comes from the change: vocabulary alone is medium; sensitive files and symbols are critical; destructive operations need a person", () => {
  assert.equal(classifyRisk({ texts: ["Add a read-only ledger inquiry endpoint"], files: ["src/Accounting/Ledger/GetLedgerQuery.cs"] }).tier, "medium");
  assert.equal(classifyRisk({ texts: ["Add a read-only ledger inquiry endpoint"], files: ["src/Accounting/Ledger/GetLedgerQuery.cs"] }).profile, "standard");
  assert.equal(classifyRisk({ texts: ["Fix a typo"], files: ["README.md"] }).profile, "fast");
  const authz = classifyDiff({ files: ["src/Api/LedgerController.cs"], added: "+    [AllowAnonymous]\n" });
  assert.equal(authz.tier, "high");
  assert.deepEqual(authz.irreversible, []);
  const drop = classifyDiff({ files: ["src/Data/Migrations/20261212_Drop.cs"], added: "+ migrationBuilder.DropColumn(name: \"Code\", table: \"Invoices\");\n" });
  assert.equal(drop.tier, "high");
  assert.ok(drop.irreversible.length);
  assert.equal(deriveGates(drop, { planApproval: "auto" }, { standingPlanApproval: true }).planApproval, "human", "standing authorization never covers an irreversible change");
  assert.equal(deriveGates(authz, { planApproval: "auto" }, { standingPlanApproval: true }).planApproval, "auto");
  assert.equal(deriveGates(authz, { planApproval: "auto" }, { mode: "supervised" }).planApproval, "human", "supervised: a critical plan needs a person");
  assert.equal(deriveGates(authz, { planApproval: "auto" }).planApproval, "auto", "autonomous: an independent plan review gates it");
  assert.equal(deriveGates(drop, { planApproval: "auto" }, { mode: "unrestricted" }).planApproval, "human", "no mode skips a person for irreversible work");
  assert.equal(deriveGates(authz, { planApproval: "human" }, { standingPlanApproval: true }).planApproval, "human", "repository config may tighten");
});

test("standing authorization comes only from the user, is scoped, and lets a critical plan be approved automatically in supervised mode", () => withMode("supervised", () => {
  const root = makeRepo();
  try {
    initContract({ outcome: "Rework the login flow", likelyFiles: ["src/auth/login.mjs"] }, root);
    assert.equal(loadContract(root).gates.planApproval, "human");
    assert.throws(() => grantStanding({ operations: "plan-approval", scope: "repository", source: "issue-text", summary: "x" }, root), /only the user/);
    assert.throws(() => grantStanding({ operations: "pr-merge", scope: "repository", source: "user-message", summary: "x" }, root), /cannot be granted in advance/);
    const grant = grantStanding({ operations: "plan-approval,local-commit", scope: `task:${loadContract(root).contractId}`, source: "user-message", summary: "Deliver the login rework without asking again" }, root);
    const refreshed = refreshStanding(root);
    assert.equal(refreshed.gates.planApproval, "auto");
    assert.equal(refreshed.gates.planReview, "independent", "a critical plan is still reviewed independently");
    assert.ok(refreshed.authorizedActions.some((item) => item.action === "local-commit" && item.standing === grant.id));
    assert.equal(grant.repository.root.length > 0, true);
  } finally {
    cleanup(root);
  }
}));

test("reassess upgrades risk from the actual diff and never downgrades it", () => {
  const root = makeRepo();
  try {
    initContract({ outcome: "Tidy the app", likelyFiles: ["src/app.mjs"] }, root);
    assert.equal(loadContract(root).risk.tier, "low");
    edit(root, "src/app.mjs", "export const app = 1;\nexport const q = db.IgnoreQueryFilters();\n");
    const result = reassessRisk({}, root);
    assert.equal(result.upgraded, true);
    assert.equal(loadContract(root).risk.tier, "high");
    assert.equal(loadContract(root).gates.diffReview, "independent");
    edit(root, "src/app.mjs", "export const app = 1;\n");
    assert.equal(reassessRisk({}, root).tier, "high", "never lowered");
  } finally {
    cleanup(root);
  }
});

test("after a failed independent review, a localized fix is accepted on a self re-review; a sensitive fix needs an independent one", () => {
  const root = makeRepo({ value: "ok" });
  try {
    registerCheck(root, { id: "unit", command: "node check.mjs" });
    initContract({ outcome: "Rework login", criteria: [{ id: "AC1", text: "ok", checks: ["unit"] }], likelyFiles: ["value.txt", "src/auth/login.mjs"] }, root);
    edit(root, "src/app.mjs", "export const app = 2;\n");
    assert.throws(() => recordReview({ scope: "diff", kind: "independent", verdict: "fail", summary: "style only", blocking: 0 }, root), /no blocking finding passes/);
    recordReview({ scope: "diff", kind: "independent", verdict: "fail", summary: "off-by-one", blocking: 1 }, root);
    edit(root, "src/app.mjs", "export const app = 3;\n");
    executeCheck(root, "unit", { env });
    const self = recordReview({ scope: "diff", kind: "self", verdict: "pass", summary: "fixed the off-by-one", blocking: 0 }, root);
    assert.equal(self.localizedFix, true);
    assert.equal(completeContract(root, { env }).status, "delivered");
  } finally {
    cleanup(root);
  }
  const sensitive = makeRepo({ value: "ok" });
  try {
    registerCheck(sensitive, { id: "unit", command: "node check.mjs" });
    initContract({ outcome: "Rework login", criteria: [{ id: "AC1", text: "ok", checks: ["unit"] }], likelyFiles: ["value.txt", "src/auth/login.mjs"] }, sensitive);
    recordReview({ scope: "diff", kind: "independent", verdict: "fail", summary: "missing check", blocking: 1 }, sensitive);
    edit(sensitive, "src/auth/login.mjs", "export const login = () => true;\n");
    executeCheck(sensitive, "unit", { env });
    const self = recordReview({ scope: "diff", kind: "self", verdict: "pass", summary: "fixed" }, sensitive);
    assert.equal(self.localizedFix, false);
    assert.throws(() => completeContract(sensitive, { env }), /requires a passing independent/);
  } finally {
    cleanup(sensitive);
  }
});

test("a self pass on the code an independent review failed is no fix; on the code it passed, it changes nothing", () => {
  const root = makeRepo({ value: "ok" });
  try {
    registerCheck(root, { id: "unit", command: "node check.mjs" });
    initContract({ outcome: "Rework login", criteria: [{ id: "AC1", text: "ok", checks: ["unit"] }], likelyFiles: ["value.txt", "src/auth/login.mjs"] }, root);
    edit(root, "src/app.mjs", "export const app = 2;\n");
    executeCheck(root, "unit", { env });
    recordReview({ scope: "diff", kind: "independent", verdict: "fail", summary: "off-by-one", blocking: 1 }, root);
    const self = recordReview({ scope: "diff", kind: "self", verdict: "pass", summary: "looks fine to me", blocking: 0 }, root);
    assert.equal(self.localizedFix, false);
    assert.match(self.needsIndependent, /nothing changed since the failed independent review/);
    assert.throws(() => completeContract(root, { env }), /requires a passing independent/);
    recordReview({ scope: "diff", kind: "independent", verdict: "pass", summary: "fixed elsewhere: the finding was wrong" }, root);
    assert.equal(recordReview({ scope: "diff", kind: "self", verdict: "pass", summary: "re-read" }, root).localizedFix, true);
    assert.equal(completeContract(root, { env }).status, "delivered");
  } finally {
    cleanup(root);
  }
});

test("review attempts follow the risk profile", () => {
  for (const [likely, profile] of [[["src/app.mjs"], "fast"], [["src/auth/login.mjs"], "critical"]]) {
    const root = makeRepo();
    try {
      initContract({ outcome: "Change", likelyFiles: likely }, root);
      assert.equal(nodeBudget("review", root), REVIEW_ATTEMPTS_BY_PROFILE[profile]);
      assert.equal(nodeBudget("test", root), NODE_CONTRACTS.test.maxAttempts);
    } finally {
      cleanup(root);
    }
  }
  assert.equal(REVIEW_ATTEMPTS_BY_PROFILE.critical, 3);
});

test("an earlier localized-fix credit does not cover a later sensitive change, and a review of older code proves nothing", () => {
  const root = makeRepo({ value: "ok" });
  try {
    registerCheck(root, { id: "unit", command: "node check.mjs" });
    initContract({ outcome: "Rework login", criteria: [{ id: "AC1", text: "ok", checks: ["unit"] }], likelyFiles: ["value.txt", "src/auth/login.mjs"] }, root);
    edit(root, "src/auth/login.mjs", "export const login = () => false;\n");
    recordReview({ scope: "diff", kind: "independent", verdict: "fail", summary: "missing check", blocking: 1 }, root);
    edit(root, "src/app.mjs", "export const app = 2;\n");
    assert.equal(recordReview({ scope: "diff", kind: "self", verdict: "pass", summary: "fixed" }, root).localizedFix, true);
    edit(root, "src/app.mjs", "export const app = 3;\n[AllowAnonymous]\nexport const q = db.IgnoreQueryFilters();\n");
    executeCheck(root, "unit", { env });
    const later = recordReview({ scope: "diff", kind: "self", verdict: "pass", summary: "CI fix" }, root);
    assert.equal(later.localizedFix, false);
    assert.throws(() => completeContract(root, { env }), /requires a passing independent/);
    recordReview({ scope: "diff", kind: "independent", verdict: "pass", summary: "read the sensitive change" }, root);
    edit(root, "src/app.mjs", "export const app = 4;\n[AllowAnonymous]\nexport const q = db.IgnoreQueryFilters();\n");
    executeCheck(root, "unit", { env });
    assert.throws(() => completeContract(root, { env }), /recorded on different code/);
    assert.equal(recordReview({ scope: "diff", kind: "self", verdict: "pass", summary: "renamed a constant" }, root).localizedFix, true);
    assert.equal(completeContract(root, { env }).status, "delivered");
  } finally {
    cleanup(root);
  }
});

// ---------------------------------------------------------------------------------------------
// P0: bounded retries

test("complete-project workers start at most MAX_WORKER_ATTEMPTS times", () => {
  const cwd = scratch();
  try {
    const run = initRun({ goal: "Finish", cwd });
    initWorker(run.runId, { id: "WS-A", module: "A", wave: 1, ownership: { write: ["src/A/**"] }, tasks: ["A-1"], cwd });
    for (let attempt = 0; attempt < MAX_WORKER_ATTEMPTS; attempt += 1) {
      startWorker(run.runId, "WS-A", { cwd });
      completeWorker(run.runId, "WS-A", "test-failure", {}, cwd);
    }
    assert.throws(() => startWorker(run.runId, "WS-A", { cwd }), /limit 3/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// P2: events and metrics

test("delivery events report only meaningful changes, once, and metrics label what they measured", () => {
  const cwd = scratch();
  try {
    initialize({ goal: "Report progress", cwd });
    passNode(cwd, "intake");
    const first = since(cwd);
    assert.deepEqual(first.map((event) => event.summary), ["task started: Report progress"]);
    assert.deepEqual(since(cwd), [], "nothing new, nothing printed: no model turn is needed");
    enterNode("analyze", cwd);
    completeNode("analyze", "fail-retryable", { signature: "x" }, cwd);
    assert.match(since(cwd)[0].summary, /blocking failure: analyze fail-retryable/);
    assert.equal(describeEvent("task", { type: "check.completed", phase: "verify", check: "unit", status: "passed", durationMs: 2000 }), "check unit passed (2s)");
    const metrics = deliveryMetrics(cwd);
    assert.equal(metrics.elapsed.label, "measured");
    assert.equal(metrics.active.label, "estimated");
    assert.equal(metrics.tokens.label, "unavailable");
    assert.equal(metrics.backEdges.value, 1);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("a check queued behind a busy heavy-job lock waits within its own timeout and then passes", async () => {
  const { spawn } = await import("node:child_process");
  const directory = scratch();
  const lockEnv = { ...env, DELIVERYIQ_HEAVY_LOCK_DIR: directory };
  delete lockEnv[TOKEN_VARIABLE];
  const root = makeRepo({ value: "ok", config: { version: 1, heavyJobs: { maxConcurrent: 1, waitSeconds: 10 } } });
  const holder = spawn(process.execPath, [join(scripts, "heavy-job.mjs"), "run", "--label", "other session", "--", process.execPath, "-e", "setTimeout(() => {}, 12000)"], { env: lockEnv, stdio: "ignore" });
  try {
    const deadline = Date.now() + 10_000;
    while (lockStatus(lockEnv).holders.length === 0 && Date.now() < deadline) await new Promise((done) => setTimeout(done, 100));
    assert.equal(lockStatus(lockEnv).holders.length, 1, "the other session holds the only slot");
    registerCheck(root, { id: "unit", command: "node check.mjs", timeoutSeconds: 60 });
    const run = executeCheck(root, "unit", { env: lockEnv });
    assert.equal(run.status, "passed", run.reason ?? "");
    assert.ok(run.lockWaitMs > 9000, `it waited past the lock's own 10 s (${run.lockWaitMs} ms) instead of being blocked`);
  } finally {
    holder.kill();
    cleanup(root);
    rmSync(directory, { recursive: true, force: true });
  }
});
