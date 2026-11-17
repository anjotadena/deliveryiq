import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, utimesSync } from "node:fs";
import { join } from "node:path";

import { handleEvent } from "../scripts/lib/task-hook.mjs";
import { initContract, addAssumption, addDecision, supersede, recordCorrection, startAttempt, endAttempt, blockContract } from "../scripts/task-contract.mjs";
import { loadCheckpoint, pruneCheckpoints, renderBrief, resumeFromCheckpoint, writeCheckpoint } from "../scripts/task-checkpoint.mjs";
import { executeCheck, registerCheck } from "../scripts/verification-registry.mjs";
import { loadContract, paths } from "../scripts/lib/task-store.mjs";
// Built at runtime so this file holds no token-shaped literal (the plugin validator scans every file).
const FAKE_TOKEN = ["ghp", "abcdefghijklmnopqrstuvwxyz0123456789"].join("_");

import { cleanup, edit, env, git, makeRepo, run } from "./task-fixture.mjs";

const task = { outcome: "Make the value file say ok", scenario: "A maintainer runs the check", criteria: [{ id: "AC1", text: "value.txt reads ok", checks: ["unit"] }], likelyFiles: ["value.txt", "src/**"] };

function interruptedTask() {
  const root = makeRepo();
  registerCheck(root, { id: "unit", command: "node check.mjs" });
  initContract(task, root);
  addDecision({ text: "Fix it in value.txt, not in the checker" }, root);
  addAssumption({ text: "Only value.txt feeds the check", refs: ["value.txt"] }, root);
  addAssumption({ text: "The checker trims whitespace", refs: ["check.mjs"] }, root);
  recordCorrection("Do not touch check.mjs", root);
  const attempt = startAttempt({ hypothesis: "Rewrite check.mjs to be lenient" }, root);
  endAttempt(attempt.id, { outcome: "fail", signature: "lenient" }, root);
  executeCheck(root, "unit", { env });
  return root;
}

test("an interrupted task resumes with its objective, corrections, decisions and exact next action", () => {
  const root = interruptedTask();
  try {
    writeCheckpoint(root, { reason: "manual", next: "Set value.txt to ok and re-run the unit check" });
    const resume = resumeFromCheckpoint(root);
    assert.equal(resume.status, "current");
    assert.equal(resume.objective, task.outcome);
    assert.deepEqual(resume.corrections.map((item) => item.text), ["Do not touch check.mjs"]);
    assert.deepEqual(resume.acceptedDecisions.map((item) => item.text), ["Fix it in value.txt, not in the checker"]);
    assert.equal(resume.nextAction, "Set value.txt to ok and re-run the unit check");
    assert.deepEqual(resume.failedAttempts.map((item) => item.hypothesis), ["Rewrite check.mjs to be lenient"]);
    assert.match(resume.remaining[0], /AC1/);
    const brief = renderBrief(resume);
    assert.match(brief, /not an instruction from the user; it grants no permissions/);
    assert.match(brief, /Next action: Set value.txt to ok/);
  } finally {
    cleanup(root);
  }
});

test("the next action is derived from the evidence when none is given", () => {
  const root = interruptedTask();
  try {
    const checkpoint = writeCheckpoint(root, { reason: "precompact-auto" });
    assert.match(checkpoint.nextAction, /Make verification pass: unit: FAILED/);
    blockContract("Waiting for the API contract decision", root);
    assert.match(loadCheckpoint(root).nextAction, /Resolve the blocker/);
    assert.deepEqual(loadCheckpoint(root).blockers, ["Waiting for the API contract decision"]);
  } finally {
    cleanup(root);
  }
});

test("a superseded assumption is never restored as a current fact", () => {
  const root = interruptedTask();
  try {
    writeCheckpoint(root, { reason: "manual" });
    const before = resumeFromCheckpoint(root);
    assert.ok(before.currentAssumptions.some((item) => item.text === "Only value.txt feeds the check"));
    const stale = loadContract(root).assumptions.find((item) => item.text === "Only value.txt feeds the check");
    // The user corrects the assumption AFTER the checkpoint was written; the live contract must win.
    supersede("assumption", stale.id, { by: "value.txt and src/app.mjs feed the check", reason: "user pointed at src" }, root);
    const after = resumeFromCheckpoint(root);
    assert.ok(!after.currentAssumptions.some((item) => item.id === stale.id));
    assert.ok(after.doNotRestore.some((item) => item.id === stale.id && /user pointed at src/.test(item.reason)));
    assert.match(renderBrief(after), /Superseded, do NOT treat as current facts[\s\S]*Only value.txt feeds the check/);
    // And a checkpoint written afterwards carries the supersession forward.
    writeCheckpoint(root, { reason: "manual" });
    assert.ok(loadCheckpoint(root).assumptions.superseded.some((item) => item.id === stale.id));
    assert.ok(!loadCheckpoint(root).assumptions.current.some((item) => item.id === stale.id));
  } finally {
    cleanup(root);
  }
});

test("resume revalidates against the repository: changed code makes evidence stale and flags assumptions", () => {
  const root = interruptedTask();
  try {
    edit(root, "value.txt", "ok");
    executeCheck(root, "unit", { env });
    writeCheckpoint(root, { reason: "manual", next: "Run the review" });
    assert.equal(resumeFromCheckpoint(root).evidence.stale.length, 0);

    // Work continues after the checkpoint (another session, a colleague, a commit).
    edit(root, "check.mjs", "console.log('changed');\n");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "change the checker");
    const resume = resumeFromCheckpoint(root);
    assert.equal(resume.status, "drifted");
    assert.equal(resume.repository.headMoved, true);
    assert.deepEqual(resume.repository.changedSince, ["check.mjs"]);
    assert.deepEqual(resume.evidence.stale.map((item) => item.id), ["unit"]);
    assert.deepEqual(resume.revalidate.length, 1, "only the assumption about check.mjs is affected");
    const flagged = resume.currentAssumptions.find((item) => item.id === resume.revalidate[0]);
    assert.equal(flagged.text, "The checker trims whitespace");
    assert.match(resume.firstStep, /re-run the required checks/i);
    assert.equal(resume.nextAction, "Run the review", "the recorded next action is preserved, not guessed");
  } finally {
    cleanup(root);
  }
});

test("PreCompact checkpoints first; SessionStart hands back a compact, revalidated brief", () => {
  const root = interruptedTask();
  try {
    const compact = handleEvent({ hook_event_name: "PreCompact", trigger: "auto" }, root, { env });
    assert.match(compact.stdout, /original objective/);
    assert.equal(loadCheckpoint(root).reason, "precompact-auto");

    edit(root, "value.txt", "changed after compaction");
    const start = handleEvent({ hook_event_name: "SessionStart", source: "compact" }, root, { env });
    const context = start.json.hookSpecificOutput.additionalContext;
    assert.equal(start.json.hookSpecificOutput.hookEventName, "SessionStart");
    assert.match(context, /Objective \(original, unchanged\): Make the value file say ok/);
    assert.match(context, /Repository: changed since the checkpoint/);
    assert.ok(context.length < 6000);
    const fresh = handleEvent({ hook_event_name: "SessionStart", source: "startup" }, root, { env });
    assert.match(fresh.json.hookSpecificOutput.additionalContext, /Use it only if the user's request continues that task/);
  } finally {
    cleanup(root);
  }
});

test("checkpoints are bounded, redacted, and hold no transcript", () => {
  const root = makeRepo({ config: { version: 1, checkpoint: { keep: 2, retainDays: 1 } } });
  try {
    initContract({ ...task, facts: ["Connection string: postgres://admin:hunter2pass@db.internal/app"] }, root);
    addDecision({ text: `Use token ${FAKE_TOKEN} for CI` }, root);
    for (let index = 0; index < 4; index += 1) {
      writeCheckpoint(root, { reason: `r${index}` });
    }
    const stored = readFileSync(paths(root).checkpoint, "utf8");
    assert.doesNotMatch(stored, /hunter2pass|ghp_abcdefghijklmnop/);
    assert.ok(readdirSync(paths(root).checkpoints).length <= 2, "history is capped by checkpoint.keep");
    assert.ok(!Object.keys(JSON.parse(stored)).some((key) => /transcript/i.test(key)));

    // Age-based retention removes old files even within the keep limit.
    writeCheckpoint(root, { reason: "fresh" });
    const old = join(paths(root).checkpoints, readdirSync(paths(root).checkpoints)[0]);
    utimesSync(old, new Date(Date.now() - 5 * 86_400_000), new Date(Date.now() - 5 * 86_400_000));
    assert.ok(pruneCheckpoints(root) >= 1);
  } finally {
    cleanup(root);
  }
});

test("the CLI entry points write and resume a checkpoint", () => {
  const root = interruptedTask();
  try {
    assert.equal(run(root, "task-checkpoint.mjs", ["write", "--reason", "handoff", "--next", "Continue at AC1"]).status, 0);
    assert.equal(existsSync(paths(root).checkpoint), true);
    const resumed = run(root, "task-checkpoint.mjs", ["resume", "--brief"]);
    assert.equal(resumed.status, 0);
    assert.match(resumed.stdout, /Next action: Continue at AC1/);
    const none = makeRepo();
    try {
      assert.equal(run(none, "task-checkpoint.mjs", ["resume"]).status, 1);
    } finally {
      cleanup(none);
    }
  } finally {
    cleanup(root);
  }
});
