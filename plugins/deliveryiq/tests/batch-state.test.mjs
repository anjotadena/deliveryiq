import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { abortPlan, claim, createPlan, deferTask, finishTask, integrate, loadPlan, markDelivered, markLanded, metrics, nextStep, planStatus, prBody, release, resolvePartial, retryTask, reviewPlan, startBatch } from "../scripts/batch-state.mjs";
import { evaluateWrite } from "../scripts/completion-guard.mjs";
import { openLedgers } from "../scripts/hook-stop-gate.mjs";
import { codeRoot, findRoot } from "../scripts/lib/task-store.mjs";
import { authorize, initContract } from "../scripts/task-contract.mjs";
import { evaluateGate, executeCheck, registerCheck } from "../scripts/verification-registry.mjs";
import { loadWorkspaces, sweep } from "../scripts/lib/workspaces.mjs";
import { cleanup, git, makeRepo, run } from "./task-fixture.mjs";

// The plan is stored with its settings, so a test can allow parallel work whatever this machine has free.
function repo({ config = {}, ...options } = {}) {
  const root = makeRepo({ ...options, config: { version: 1, worktrees: { minFreeGb: 1, lowFreeGb: 1, memoryPerAgentGb: 1 }, ...config } });
  git(root, "branch", "-M", "main");
  git(root, "config", "user.name", "t");
  git(root, "config", "user.email", "t@example.test");
  return root;
}

const task = (id, extra = {}) => ({ id, title: `Task ${id}`, criteria: [`${id} works`], effort: "small", paths: [`src/${id}/**`], ...extra });
const done = (extra = {}) => ({ status: "completed", summary: "Did it", criteria: [{ id: "AC1", status: "met", evidence: "observed" }], validation: [{ command: "node check.mjs", result: "pass" }], ...extra });
const failed = (extra = {}) => ({ status: "failed", summary: "Broke", category: "test", signature: "t:x", ...extra });

function commit(workspace, file, content = "x\n", message = `change ${file}`) {
  mkdirSync(dirname(join(workspace, file)), { recursive: true });
  writeFileSync(join(workspace, file), content);
  git(workspace, "add", "-A");
  git(workspace, "commit", "-q", "-m", message);
  return git(workspace, "rev-parse", "HEAD");
}

function begin(root, tasks, options) {
  createPlan(root, { goal: "Ship it", tasks }, options);
  return startBatch(root, "B1");
}

test("sequential tasks: one worktree, fresh assignments, attributed commits, one pull request, then automatic cleanup", () => {
  const root = repo();
  try {
    const { workspace, branch } = begin(root, [task("A", { effort: "medium" }), task("B", { effort: "medium", dependsOn: ["A"] }), task("C", { effort: "medium", dependsOn: ["B"] })]);
    assert.notEqual(workspace, root);
    assert.equal(git(root, "status", "--porcelain"), "", "the worktree does not show up in the main checkout");
    const seen = new Set();
    for (const id of ["A", "B", "C"]) {
      const step = nextStep(root);
      assert.equal(step.action, "run");
      assert.equal(step.assignments.length, 1);
      const assignment = claim(root, step.assignments[0].id);
      seen.add(assignment.workspace);
      const brief = readFileSync(assignment.brief, "utf8");
      assert.match(brief, new RegExp(`## ${id}:`));
      for (const other of ["A", "B", "C"].filter((name) => name !== id)) assert.doesNotMatch(brief, new RegExp(`## ${other}:`), "a brief carries only its own tasks");
      const sha = commit(workspace, `src/${id}/x.mjs`);
      finishTask(root, id, done());
      assert.deepEqual(loadPlan(root).tasks.find((item) => item.id === id).commits, [sha]);
    }
    assert.deepEqual([...seen], [workspace], "every agent used the same worktree");
    const gate = nextStep(root);
    assert.equal(gate.action, "validate");
    assert.deepEqual(gate.notDelivered, []);

    const body = prBody(root, "B1");
    for (const heading of ["Objective", "Tasks", "Acceptance criteria", "Validation", "Security", "Not included", "Rollback"]) assert.match(body, new RegExp(`## ${heading}`));
    assert.match(body, /A\.AC1/);

    markDelivered(root, "B1", { pr: "https://example.test/pull/1" });
    assert.equal(sweep(root).removed.length, 0, "an open pull request keeps its worktree");
    assert.ok(existsSync(workspace));
    git(root, "merge", "-q", "--squash", branch);
    git(root, "commit", "-q", "-m", "squashed (#1)");
    const swept = sweep(root);
    assert.deepEqual(swept.removed.map((item) => item.batchId), ["B1"], JSON.stringify(swept.kept));
    assert.equal(existsSync(workspace), false);
    assert.ok(git(root, "rev-parse", branch), "the branch stays");
    const measured = metrics(root, { home: join(root, "no-home") });
    assert.equal(measured.measured.agents.inExtraWorktrees, 0);
    assert.equal(measured.measured.tokens, null);
    assert.match(measured.unavailable[0], /tokens/);
  } finally {
    cleanup(root);
  }
});

test("independent large tasks run in parallel in separate worktrees, guarded from each other, then integrate", (t) => {
  const root = repo();
  try {
    const { workspace, branch } = begin(root, [task("A", { effort: "medium" }), task("B", { effort: "medium" })]);
    const step = nextStep(root);
    if (step.assignments.length === 1) return t.skip(step.note);
    const first = claim(root, "B1-U1");
    const second = claim(root, "B1-U2");
    assert.equal(first.workspace, workspace);
    assert.notEqual(second.workspace, workspace);
    const write = (path) => evaluateWrite({ tool_name: "Write", tool_input: { file_path: path } }, root);
    assert.equal(write(join(second.workspace, "src", "B", "x.mjs")), null);
    assert.equal(write(join(second.workspace, "src", "A", "x.mjs")).hookSpecificOutput.permissionDecision, "deny");
    assert.equal(write(join(workspace, "src", "B", "x.mjs")).hookSpecificOutput.permissionDecision, "deny");
    assert.equal(nextStep(root).action, "wait");

    const b = commit(second.workspace, "src/B/x.mjs");
    finishTask(root, "B", done());
    assert.throws(() => integrate(root, "B1-U2"), /working in the batch workspace/);
    commit(workspace, "src/A/x.mjs");
    finishTask(root, "A", done());
    assert.deepEqual(nextStep(root), { action: "integrate", assignments: ["B1-U2"] });
    const result = integrate(root, "B1-U2");
    assert.equal(result.removedWorktrees, 1, JSON.stringify(result));
    assert.equal(existsSync(second.workspace), false);
    assert.ok(git(root, "branch", "--contains", b).includes(branch), "commit ids survive integration");
    assert.equal(write(join(workspace, "src", "B", "x.mjs")), null, "the guard ends with the parallel phase");
    assert.equal(nextStep(root).action, "validate");
  } finally {
    cleanup(root);
  }
});

test("an integration conflict is reported, changes nothing, and can be resolved and retried", (t) => {
  const root = repo();
  try {
    const { workspace, branch } = begin(root, [task("A", { effort: "medium" }), task("B", { effort: "medium" })]);
    if (nextStep(root).assignments.length === 1) return t.skip("too little free memory or disk for a second agent");
    claim(root, "B1-U1");
    const slot = claim(root, "B1-U2").workspace;
    commit(workspace, "value.txt", "from a\n");
    finishTask(root, "A", done());
    commit(slot, "value.txt", "from b\n");
    finishTask(root, "B", done());
    const head = git(workspace, "rev-parse", "HEAD");
    assert.deepEqual(integrate(root, "B1-U2").files, ["value.txt"]);
    assert.equal(git(workspace, "rev-parse", "HEAD"), head);
    assert.equal(git(workspace, "status", "--porcelain"), "");
    assert.equal(nextStep(root).action, "resolve-conflict");
    assert.throws(() => git(slot, "merge", branch));
    commit(slot, "value.txt", "both\n", "resolve");
    assert.equal(integrate(root, "B1-U2").status, "integrated");
  } finally {
    cleanup(root);
  }
});

test("a completion claim that Git or the criteria do not support is rejected", () => {
  const root = repo();
  try {
    const { workspace } = begin(root, [task("A"), task("B", { type: "bugfix" })]);
    claim(root, "B1-U1");
    assert.throws(() => finishTask(root, "A", done()), /no commit/);
    writeFileSync(join(workspace, "stray.txt"), "x");
    assert.throws(() => finishTask(root, "A", done()), /uncommitted files: stray.txt/);
    commit(workspace, "src/A/x.mjs");
    assert.throws(() => finishTask(root, "A", done({ criteria: [] })), /A\.AC1 is not shown as met/);
    assert.throws(() => finishTask(root, "A", done({ criteria: [{ id: "AC1", status: "met" }] })), /with evidence/);
    assert.throws(() => finishTask(root, "A", done({ validation: [{ command: "x", result: "fail" }] })), /each one passed/);
    finishTask(root, "A", done());
    assert.throws(() => finishTask(root, "A", done()), /not being worked on/);
    commit(workspace, "src/B/x.mjs");
    assert.throws(() => finishTask(root, "B", done()), /regression/);
    finishTask(root, "B", done({ regression: "b.test failed before the fix" }));
  } finally {
    cleanup(root);
  }
});

test("a failed task saves its uncommitted work, retries with a fresh brief, and stops without progress; others continue", () => {
  const root = repo();
  try {
    const { workspace } = begin(root, [task("A", { effort: "medium" }), task("B", { effort: "medium", dependsOn: ["A"] }), task("C", { effort: "medium", paths: [] })]);
    claim(root, "B1-U1");
    writeFileSync(join(workspace, "draft.txt"), "half done\n");
    writeFileSync(join(workspace, "value.txt"), "edited\n");
    const first = finishTask(root, "A", failed({ nextActions: ["try another way"] }));
    assert.equal(first.status, "retry");
    assert.equal(git(workspace, "status", "--porcelain"), "");
    assert.equal(git(root, "show", `${first.savedUncommittedWork}:draft.txt`), "half done", "nothing was lost");

    const again = claim(root, "B1-U1");
    assert.match(readFileSync(again.brief, "utf8"), /Previous attempt \(failed\): Broke Next: try another way/);
    assert.equal(finishTask(root, "A", failed()).status, "blocked", "the same failure twice with no new commit");
    const step = nextStep(root);
    assert.deepEqual(step.assignments.map((item) => item.tasks), [["C"]], "an independent task continues");
    claim(root, step.assignments[0].id);
    commit(workspace, "c.txt");
    finishTask(root, "C", done());
    const end = nextStep(root);
    assert.equal(end.action, "validate");
    assert.deepEqual(end.notDelivered.map(({ id, status }) => `${id}:${status}`), ["A:blocked", "B:deferred"]);
    assert.match(prBody(root, "B1"), /A Task A: blocked, test: Broke/);

    retryTask(root, "A", "the missing fixture exists now");
    assert.deepEqual(nextStep(root).assignments.map((item) => item.tasks), [["A"]]);
  } finally {
    cleanup(root);
  }
});

test("an interrupted agent: committed and uncommitted work stays, the attempt is not charged, completed tasks are not redone", () => {
  const root = repo();
  try {
    const { workspace } = begin(root, [task("A"), task("B")]);
    claim(root, "B1-U1");
    commit(workspace, "src/A/x.mjs");
    finishTask(root, "A", done());
    const early = commit(workspace, "src/B/part.mjs");
    writeFileSync(join(workspace, "wip.txt"), "wip\n");
    assert.equal(nextStep(root).action, "wait");
    assert.deepEqual(release(root, "B1-U1").unfinished, ["B"]);
    assert.ok(existsSync(join(workspace, "wip.txt")));
    assert.equal(startBatch(root, "B1").workspace, workspace, "restarting the batch is safe while work is uncommitted");
    const again = claim(root, "B1-U1");
    assert.deepEqual(again.tasks, ["B"]);
    assert.match(readFileSync(again.brief, "utf8"), /was interrupted here/);
    const late = commit(workspace, "src/B/x.mjs");
    finishTask(root, "B", done());
    const record = loadPlan(root).tasks.find((item) => item.id === "B");
    assert.deepEqual(record.commits, [early, late]);
    assert.equal(record.attempts, 1);
  } finally {
    cleanup(root);
  }
});

test("commits of a task that was given up must be reverted or kept on purpose", () => {
  const root = repo();
  try {
    const { workspace } = begin(root, [task("A"), task("B")]);
    claim(root, "B1-U1");
    const sha = commit(workspace, "src/A/x.mjs");
    finishTask(root, "A", failed({ status: "blocked", category: "requirements" }));
    commit(workspace, "src/B/x.mjs");
    finishTask(root, "B", done());
    assert.equal(nextStep(root).action, "resolve-partial");
    assert.throws(() => resolvePartial(root, "A", { reverted: true }), /Not reverted yet/);
    git(workspace, "revert", "--no-edit", sha);
    resolvePartial(root, "A", { reverted: true });
    assert.equal(nextStep(root).action, "validate");
  } finally {
    cleanup(root);
  }
});

test("later batches: a dependent one builds on the open branch; one whose prerequisite was given up is deferred, not dropped", () => {
  const root = repo();
  try {
    const { workspace, branch } = begin(root, [task("A", { isolate: "own rollout" }), task("B", { dependsOn: ["A"] }), task("C", { isolate: "separate" }), task("D", { isolate: "needs C", dependsOn: ["C"] })]);
    claim(root, "B1-U1");
    commit(workspace, "src/A/x.mjs");
    finishTask(root, "A", done());
    markDelivered(root, "B1", { pr: "1" });
    const plan = loadPlan(root);
    const of = (id) => plan.batches.find((batch) => batch.taskIds.includes(id)).id;
    const second = startBatch(root, of("B"));
    assert.equal(second.base, branch);
    assert.equal(second.stacked, true);
    claim(root, `${of("B")}-U1`);
    commit(second.workspace, "src/B/x.mjs");
    finishTask(root, "B", done());
    markDelivered(root, of("B"), { pr: "2" });
    startBatch(root, of("C"));
    claim(root, `${of("C")}-U1`);
    finishTask(root, "C", failed({ status: "blocked", category: "authorization" }));
    assert.equal(nextStep(root).action, "batch-blocked");
    assert.equal(nextStep(root).action, "done");
    const state = loadPlan(root);
    assert.equal(state.status, "completed");
    assert.equal(state.tasks.find((item) => item.id === "D").status, "deferred");
    assert.throws(() => markLanded(root, "B1"), /not in main as far as this clone knows/);
  } finally {
    cleanup(root);
  }
});

test("task state stays in the main checkout while checks run on the batch worktree", () => {
  const root = repo({ value: "bad" });
  try {
    const { workspace, contractFile } = begin(root, [task("A", { paths: ["value.txt"] })]);
    const contract = initContract({ ...JSON.parse(readFileSync(contractFile, "utf8")), requiredChecks: ["value"] }, root);
    assert.equal(contract.criteria[0].id, "A.AC1");
    assert.equal(findRoot(join(workspace, "src")), findRoot(root));
    assert.equal(codeRoot(root), workspace);
    // Local commits are routine in autonomous mode; strict mode needs the user's grant before a claim.
    process.env.DELIVERYIQ_PERMISSION_MODE = "strict";
    try {
      assert.throws(() => claim(root, "B1-U1"), /does not authorize local commits/);
    } finally {
      delete process.env.DELIVERYIQ_PERMISSION_MODE;
    }
    authorize("local-commit", "user-invocation", root);
    claim(root, "B1-U1");
    registerCheck(root, { id: "value", command: "node check.mjs" });
    assert.equal(executeCheck(root, "value").status, "failed");
    commit(workspace, "value.txt", "ok\n");
    assert.equal(executeCheck(root, "value").status, "passed", "the check ran in the worktree, not here");
    assert.equal(readFileSync(join(root, "value.txt"), "utf8"), "bad");
    finishTask(root, "A", done());
    assert.match(evaluateGate(root).reasons.join(), /A\.AC1/, "the gate still wants the criterion mapped to a check");
    assert.match(prBody(root, "B1"), /node check\.mjs`: passed/);
  } finally {
    cleanup(root);
  }
});

test("a state file cannot aim checks at a directory DeliveryIQ does not own", () => {
  const root = repo();
  const other = repo();
  try {
    assert.throws(() => initContract({ outcome: "x", workspace: other }, root), /not a DeliveryIQ workspace/);
    initContract({ outcome: "x" }, root);
    const file = join(root, ".claude", "deliveryiq", "contract.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), workspace: other }));
    assert.throws(() => codeRoot(root), /missing or is not owned/);
    assert.equal(evaluateGate(root).verdict, "error");
  } finally {
    cleanup(root);
    cleanup(other);
  }
});

test("modes, scope, deferral and abort never lose a task silently", () => {
  const root = repo();
  try {
    const input = { tasks: [task("A", { domain: "hris" }), task("B", { domain: "billing" })] };
    const scoped = createPlan(root, input, { mode: "batch", scope: "HRIS" });
    assert.deepEqual(scoped.outOfScope, [{ id: "B", title: "Task B" }]);
    assert.throws(() => createPlan(root, input), /still active/);
    assert.throws(() => abortPlan(root, ""), /--reason/);
    const { workspace } = startBatch(root, "B1");
    abortPlan(root, "changed priorities");
    assert.equal(loadWorkspaces(root)[0].status, "abandoned");
    sweep(root);
    assert.ok(existsSync(workspace), "abandoned work waits for the user");
    assert.throws(() => createPlan(root, input, { scope: "nothing" }), /No task belongs to scope/);
    assert.throws(() => createPlan(root, input, { mode: "yolo" }), /--mode must be/);
    createPlan(root, input);
    assert.throws(() => deferTask(root, "A", ""), /--reason/);
    deferTask(root, "A", "waiting for a decision");
    assert.equal(loadPlan(root).tasks[0].status, "deferred");
  } finally {
    cleanup(root);
  }
});

test("the review is one pass, plus security when needed, and is partitioned only above the limit", () => {
  const root = repo({ config: { version: 1, batch: { reviewPartitionLines: 200 }, worktrees: { minFreeGb: 1, lowFreeGb: 1 } } });
  try {
    const { workspace } = begin(root, [task("A", { domain: "one" }), task("B", { domain: "two", relatedTo: ["A"], description: "check permissions" })], { mode: "batch" });
    assert.throws(() => reviewPlan(root, "B1"), /review once after the last integrate/);
    for (const unit of loadPlan(root).batches[0].units) {
      claim(root, unit.id);
      for (const id of unit.taskIds) {
        commit(workspace, `src/${id}/x.mjs`, "a\n".repeat(20));
        commit(workspace, `locks/${id}/package-lock.json`, "a\n".repeat(900));
        finishTask(root, id, done());
      }
    }
    const small = reviewPlan(root, "B1");
    assert.deepEqual(small.passes.map((item) => item.pass), ["code", "security"]);
    commit(workspace, "src/A/big.mjs", "a\n".repeat(400));
    const large = reviewPlan(root, "B1");
    assert.ok(large.passes.some((item) => item.pass === "integration"));
    assert.ok(large.passes.filter((item) => item.pass === "code").length >= 2);
  } finally {
    cleanup(root);
  }
});

test("the stop hook keeps a run going between batches but not while a graph decides", () => {
  const root = repo();
  try {
    createPlan(root, { tasks: [task("A")] });
    assert.match(openLedgers(root, 0)[0].summary, /still has B1/);
    writeFileSync(join(root, ".claude", "deliveryiq", "state.json"), JSON.stringify({ status: "blocked", currentNode: "approve" }));
    assert.deepEqual(openLedgers(root, 0), []);
  } finally {
    cleanup(root);
  }
});

test("the command line reads a plan from stdin, finds the delivery from inside its worktree, and reports errors", () => {
  const root = repo();
  try {
    const planned = run(root, "batch-state.mjs", ["plan", "--file", "-"], JSON.stringify({ tasks: [task("A")] }));
    assert.equal(planned.status, 0, planned.stderr);
    assert.equal(planned.json.pullRequests, 1);
    const { workspace } = run(root, "batch-state.mjs", ["start", "B1"]).json;
    assert.equal(run(workspace, "batch-state.mjs", ["status"]).json.planId, planned.json.planId);
    const bad = run(root, "batch-state.mjs", ["claim", "B9-U9"]);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /No assignment B9-U9/);
    assert.equal(run(root, "batch-state.mjs", ["nope"]).status, 2);
  } finally {
    cleanup(root);
  }
});

const taskIn = (root, id) => loadPlan(root).tasks.find((item) => item.id === id);

test("unfinished work reached through a link is never saved, because resetting it would delete files elsewhere", (t) => {
  const root = repo();
  const outside = mkdtempSync(join(realpathSync.native(tmpdir()), "deliveryiq-outside-"));
  try {
    writeFileSync(join(outside, "k.txt"), "mine");
    const { workspace } = begin(root, [task("A")]);
    claim(root, "B1-U1");
    try {
      symlinkSync(outside, join(workspace, "linked"), "junction");
    } catch (error) {
      return t.skip(error.message);
    }
    if (process.platform === "win32") {
      assert.throws(() => finishTask(root, "A", failed()), /link or junction/);
      assert.ok(existsSync(join(workspace, "linked")), "nothing was changed");
    } else finishTask(root, "A", failed());
    assert.equal(readFileSync(join(outside, "k.txt"), "utf8"), "mine");
  } finally {
    cleanup(root);
    rmSync(outside, { recursive: true, force: true });
  }
});

test("saved work of an earlier attempt is never overwritten after a retry", () => {
  const root = repo();
  try {
    const { workspace } = begin(root, [task("A"), task("B", { paths: [] })]);
    const unit = loadPlan(root).batches[0].units[0].id;
    claim(root, unit);
    writeFileSync(join(workspace, "draft.txt"), "first");
    const first = finishTask(root, "A", failed({ category: "requirements" }));
    commit(workspace, "b.txt");
    finishTask(root, "B", done());
    retryTask(root, "A", "answered");
    claim(root, unit);
    writeFileSync(join(workspace, "draft.txt"), "second");
    const second = finishTask(root, "A", failed());
    assert.notEqual(first.savedUncommittedWork, second.savedUncommittedWork);
    assert.equal(git(root, "show", `${first.savedUncommittedWork}:draft.txt`), "first");
    assert.equal(git(root, "show", `${second.savedUncommittedWork}:draft.txt`), "second");
    assert.ok(existsSync(join(root, ".claude", "deliveryiq", "batch", "handoffs", "A-1.json")) && existsSync(join(root, ".claude", "deliveryiq", "batch", "handoffs", "A-2.json")));
  } finally {
    cleanup(root);
  }
});

test("an assignment interrupted in the shared workspace is resumed there before finished work is merged", (t) => {
  const root = repo();
  try {
    const { workspace } = begin(root, [task("A", { effort: "medium" }), task("B", { effort: "medium" })]);
    if (nextStep(root).assignments.length === 1) return t.skip("too little free memory or disk for a second agent");
    claim(root, "B1-U1");
    const slot = claim(root, "B1-U2").workspace;
    const half = commit(workspace, "src/A/half.mjs");
    writeFileSync(join(workspace, "wip.txt"), "wip");
    const b = commit(slot, "src/B/x.mjs");
    finishTask(root, "B", done());
    release(root, "B1-U1");
    assert.deepEqual(nextStep(root).assignments.map((item) => [item.id, item.workspace]), [["B1-U1", "batch"]]);
    assert.throws(() => integrate(root, "B1-U2"), /resume it before integrating/);
    const again = claim(root, "B1-U1");
    assert.equal(again.workspace, workspace);
    assert.match(readFileSync(again.brief, "utf8"), new RegExp(`git log ${git(root, "rev-parse", "main").slice(0, 12)}\\.\\.HEAD`));
    const rest = commit(workspace, "src/A/x.mjs");
    finishTask(root, "A", done());
    integrate(root, "B1-U2");
    assert.deepEqual(taskIn(root, "A").commits, [half, rest]);
    assert.deepEqual(taskIn(root, "B").commits, [b]);
    assert.equal(nextStep(root).commitsWithoutTask, undefined);
  } finally {
    cleanup(root);
  }
});

test("commits and files of an interrupted task that is then left out are accounted for", () => {
  const root = repo();
  try {
    const { workspace } = begin(root, [task("A", { effort: "medium" }), task("B", { effort: "medium", dependsOn: [], paths: [] })]);
    claim(root, "B1-U1");
    commit(workspace, "half.mjs");
    writeFileSync(join(workspace, "wip.txt"), "wip");
    release(root, "B1-U1");
    const deferred = deferTask(root, "A", "not now");
    assert.equal(git(root, "show", `${deferred.savedUncommittedWork}:wip.txt`), "wip");
    claim(root, "B1-U2");
    commit(workspace, "b.mjs");
    finishTask(root, "B", done());
    assert.deepEqual(nextStep(root).tasks.map((item) => item.id), ["A"], "its commit may not ship unnoticed");
    resolvePartial(root, "A", { keep: "harmless helper" });
    const fix = commit(workspace, "fix.mjs", "x\n", "fix: review finding");
    assert.deepEqual(nextStep(root).commitsWithoutTask, [`${fix.slice(0, 10)} fix: review finding`]);
    assert.match(prBody(root, "B1"), /Batch-wide commits[\s\S]*fix: review finding/);
  } finally {
    cleanup(root);
  }
});

test("an assignment whose contexts keep ending is given up with its work saved and the workspace usable", () => {
  const root = repo({ config: { version: 1, batch: { maxTaskAttempts: 1 }, worktrees: { minFreeGb: 1, lowFreeGb: 1 } } });
  try {
    const { workspace } = begin(root, [task("A", { effort: "medium" }), task("B", { effort: "medium", paths: [] })]);
    claim(root, "B1-U1");
    writeFileSync(join(workspace, "wip.txt"), "wip");
    release(root, "B1-U1");
    claim(root, "B1-U1");
    const last = release(root, "B1-U1");
    assert.equal(last.status, "blocked");
    assert.equal(git(root, "show", `${last.savedUncommittedWork}:wip.txt`), "wip");
    assert.equal(claim(root, nextStep(root).assignments[0].id).workspace, workspace);
  } finally {
    cleanup(root);
  }
});

test("a blocked batch can be retried even when it was the last one, and only one batch is active at a time", () => {
  const root = repo();
  try {
    begin(root, [task("A", { isolate: "alone" }), task("B", { isolate: "alone too" })]);
    claim(root, "B1-U1");
    finishTask(root, "A", failed({ category: "authorization" }));
    assert.equal(nextStep(root).action, "batch-blocked");
    startBatch(root, "B2");
    retryTask(root, "A", "access was granted");
    assert.deepEqual(loadPlan(root).batches.map((batch) => batch.status), ["pending", "active"]);
    claim(root, "B2-U1");
    finishTask(root, "B", failed({ category: "requirements" }));
    nextStep(root);
    assert.equal(nextStep(root).batch, "B1");
    const { workspace } = startBatch(root, "B1");
    claim(root, "B1-U1");
    commit(workspace, "src/A/x.mjs");
    finishTask(root, "A", done());
    markDelivered(root, "B1", { pr: "1" });
    assert.equal(loadPlan(root).status, "completed");
    assert.equal(retryTask(root, "B", "answered").batchStatus, "pending");
    assert.equal(nextStep(root).action, "start-batch");
  } finally {
    cleanup(root);
  }
});

test("a fix after the pull request was opened can be recorded and still lands, also after a squash", () => {
  const root = repo();
  try {
    const { workspace, branch } = begin(root, [task("A")]);
    claim(root, "B1-U1");
    commit(workspace, "src/A/x.mjs");
    finishTask(root, "A", done());
    markDelivered(root, "B1", { pr: "1" });
    const fixed = commit(workspace, "src/A/fix.mjs");
    assert.equal(markDelivered(root, "B1", { pr: "1" }).head, fixed);
    commit(workspace, "src/A/fix2.mjs");
    git(root, "merge", "-q", "--squash", `${branch}~1`);
    git(root, "commit", "-qm", "squashed without the last fix");
    assert.throws(() => markLanded(root, "B1"), /not in main/);
    git(root, "merge", "-q", "--squash", branch);
    git(root, "commit", "-qm", "squashed");
    assert.equal(markLanded(root, "B1", { merged: "main" }).cleanup.removed.length, 1);
  } finally {
    cleanup(root);
  }
});

test("what depends on a failed task waits, however long the chain, and tasks never reached keep their attempts", () => {
  const root = repo();
  try {
    begin(root, [task("A"), task("B", { dependsOn: ["A"] }), task("C", { dependsOn: ["B"] })]);
    claim(root, "B1-U1");
    assert.match(finishTask(root, "A", failed({ status: "partial" })).next, /assignment finished/);
    assert.throws(() => finishTask(root, "C", done()), /not being worked on/);
    claim(root, "B1-U1");
    finishTask(root, "A", failed({ status: "partial" }));
    assert.deepEqual(["A", "B", "C"].map((id) => taskIn(root, id).attempts), [2, 0, 0]);
  } finally {
    cleanup(root);
  }
});

test("commits of a stopped worktree assignment are reported as not merged instead of asking for a revert", (t) => {
  const root = repo();
  try {
    const { workspace } = begin(root, [task("A", { effort: "medium" }), task("B", { effort: "medium" })]);
    if (nextStep(root).assignments.length === 1) return t.skip("too little free memory or disk for a second agent");
    claim(root, "B1-U1");
    const slot = claim(root, "B1-U2");
    commit(slot.workspace, "src/B/x.mjs");
    finishTask(root, "B", failed({ category: "requirements" }));
    commit(workspace, "src/A/x.mjs");
    finishTask(root, "A", done());
    assert.equal(nextStep(root).action, "validate");
    assert.match(prBody(root, "B1"), /B Task B: blocked.*not merged, saved on deliveryiq\/unit\//);
    assert.ok(existsSync(slot.workspace), "unmerged work is kept");
  } finally {
    cleanup(root);
  }
});

test("a dependent batch starts after its prerequisite landed and the branch was deleted", () => {
  const root = repo();
  try {
    const { workspace, branch } = begin(root, [task("A", { isolate: "alone" }), task("B", { dependsOn: ["A"] })]);
    claim(root, "B1-U1");
    commit(workspace, "src/A/x.mjs");
    finishTask(root, "A", done());
    markDelivered(root, "B1", { pr: "1" });
    git(root, "merge", "-q", "--no-edit", branch);
    markLanded(root, "B1");
    git(root, "branch", "-d", branch);
    assert.equal(startBatch(root, "B2").base, "main");
  } finally {
    cleanup(root);
  }
});

test("redaction cleans free text and never breaks a path", () => {
  const root = repo();
  try {
    const address = ["me", "example.com"].join("@");
    process.env.DELIVERYIQ_WORKTREE_ROOT = mkdtempSync(join(realpathSync.native(tmpdir()), `deliveryiq-${address}-`));
    const { workspace } = begin(root, [task("A", { description: `ask ${address}` })]);
    assert.ok(workspace.includes(address));
    assert.equal(loadPlan(root).batches[0].workspace, workspace);
    assert.doesNotMatch(taskIn(root, "A").description, /example\.com/);
    assert.equal(claim(root, "B1-U1").workspace, workspace);
  } finally {
    const home = process.env.DELIVERYIQ_WORKTREE_ROOT;
    delete process.env.DELIVERYIQ_WORKTREE_ROOT;
    if (home) rmSync(home, { recursive: true, force: true });
    cleanup(root);
  }
});

test("unfinished work is saved whatever way the repository ignores its .claude folder", () => {
  for (const rule of [".claude/", ".claude/*", ".claude/deliveryiq"]) {
    const root = repo();
    try {
      writeFileSync(join(root, ".gitignore"), `${rule}\n`);
      git(root, "add", ".gitignore");
      git(root, "commit", "-qm", "ignore");
      const { workspace } = begin(root, [task("A")]);
      claim(root, "B1-U1");
      mkdirSync(join(workspace, ".claude", "deliveryiq"), { recursive: true });
      writeFileSync(join(workspace, ".claude", "deliveryiq", "x.json"), "{}");
      writeFileSync(join(workspace, "wip.txt"), "wip");
      const { savedUncommittedWork: ref } = finishTask(root, "A", failed());
      assert.equal(git(root, "show", `${ref}:wip.txt`), "wip", rule);
      assert.doesNotMatch(git(root, "ls-tree", "-r", "--name-only", ref), /deliveryiq\//);
    } finally {
      cleanup(root);
    }
  }
});

test("a batch stacked on one that was merged into another batch's branch still gets that code", () => {
  const root = repo();
  try {
    const first = begin(root, [task("A", { isolate: "one" }), task("B", { isolate: "two", dependsOn: ["A"] }), task("C", { isolate: "three", dependsOn: ["B"] })]);
    const deliver = (batch, id, workspace, pr) => {
      claim(root, `${batch}-U1`);
      commit(workspace, `src/${id}/x.mjs`);
      finishTask(root, id, done());
      markDelivered(root, batch, { pr });
    };
    deliver("B1", "A", first.workspace, "1");
    const second = startBatch(root, "B2");
    deliver("B2", "B", second.workspace, "2");
    git(first.workspace, "merge", "-q", "--no-edit", second.branch); // the second pull request targeted the first one's branch
    markLanded(root, "B2");
    const third = startBatch(root, "B3");
    assert.ok(existsSync(join(third.workspace, "src", "A", "x.mjs")) && existsSync(join(third.workspace, "src", "B", "x.mjs")));
    assert.equal(third.base, first.branch);
  } finally {
    cleanup(root);
  }
});

test("saving a given-up assignment happens outside the state lock, so results recorded meanwhile survive", (t) => {
  const root = repo({ config: { version: 1, batch: { maxTaskAttempts: 1 }, worktrees: { minFreeGb: 1, lowFreeGb: 1, memoryPerAgentGb: 1 } } });
  try {
    const { workspace } = begin(root, [task("A", { effort: "medium" }), task("B", { effort: "medium" })]);
    if (nextStep(root).assignments.length === 1) return t.skip("too little free memory or disk for a second agent");
    claim(root, "B1-U1");
    release(root, "B1-U1");
    claim(root, "B1-U1");
    claim(root, "B1-U2");
    writeFileSync(join(workspace, "wip.txt"), "wip");
    // A filter runs while Git saves the file; it fails if the lock is held at that moment.
    const lock = join(root, ".claude", "deliveryiq", ".contract.lock").replace(/\\/g, "/");
    writeFileSync(join(root, ".git", "filter.cjs"), `process.exitCode = require("node:fs").existsSync(${JSON.stringify(lock)}) ? 1 : 0; process.stdin.pipe(process.stdout);`);
    git(root, "config", "filter.probe.clean", `"${process.execPath.replace(/\\/g, "/")}" "${join(root, ".git", "filter.cjs").replace(/\\/g, "/")}"`);
    git(root, "config", "filter.probe.required", "true");
    mkdirSync(join(root, ".git", "info"), { recursive: true });
    writeFileSync(join(root, ".git", "info", "attributes"), "wip.txt filter=probe\n");
    const result = release(root, "B1-U1");
    assert.equal(result.status, "blocked");
    assert.equal(git(root, "show", `${result.savedUncommittedWork}:wip.txt`), "wip");
  } finally {
    cleanup(root);
  }
});

test("a dependent batch never starts from local commits that were not pushed", () => {
  const root = repo();
  try {
    const { workspace, branch } = begin(root, [task("A", { isolate: "one" }), task("B", { dependsOn: ["A"] })]);
    claim(root, "B1-U1");
    commit(workspace, "src/A/x.mjs");
    finishTask(root, "A", done());
    markDelivered(root, "B1", { pr: "1" });
    git(root, "merge", "-q", "--no-edit", branch);
    git(root, "update-ref", "refs/remotes/origin/main", "main");
    commit(root, "private.txt");
    markLanded(root, "B1");
    const second = startBatch(root, "B2");
    assert.ok(existsSync(join(second.workspace, "src", "A", "x.mjs")));
    assert.equal(existsSync(join(second.workspace, "private.txt")), false);
  } finally {
    cleanup(root);
  }
});

test("parent mode: one integration branch, task branches, traceable closing references, one pull request, landed", (t) => {
  const root = repo();
  try {
    const parent = { ref: "#257", title: "Budgeting", alreadyCompleted: [{ ref: "#171", title: "Dashboard", status: "completed" }] };
    const tasks = [task("258", { source: "#258", effort: "medium" }), task("259", { source: "#259", effort: "medium" }), task("260", { source: "#260", dependsOn: ["258"] })];
    assert.throws(() => createPlan(root, { goal: "x", tasks }, { mode: "parent" }), /Parent mode needs "parent"/);
    assert.throws(() => createPlan(root, { goal: "x", tasks }, { branch: "feature/x" }), /--mode parent only/);
    const summary = createPlan(root, { goal: "#257 Budgeting", parent, tasks }, { mode: "parent" });
    assert.equal(summary.pullRequests, 1);
    assert.deepEqual(summary.stages, { "#258": "ready", "#259": "ready", "#260": "pending" });
    const { workspace, branch } = startBatch(root, "B1");
    assert.equal(branch, "feature/issue-257");

    const step = nextStep(root);
    const parallel = step.assignments.length > 1;
    t.diagnostic(parallel ? "sub-issues ran in parallel worktrees" : `sequential: ${step.note ?? "one assignment"}`);
    const units = step.assignments.map((item) => claim(root, item.id));
    const of = (id) => units.find((unit) => unit.tasks.includes(id));
    if (parallel) assert.match(git(of("259").workspace, "symbolic-ref", "--short", "HEAD"), /^task\/257-259$/);
    assert.equal(planStatus(root).stages["#258"], "implementing");
    commit(of("258").workspace, "src/258/x.mjs");
    finishTask(root, "258", done());
    if (of("259")) {
      commit(of("259").workspace, "src/259/x.mjs");
      finishTask(root, "259", done());
    }
    for (let guard = 0; guard < 6; guard += 1) {
      const next = nextStep(root);
      if (next.action === "integrate") next.assignments.forEach((id) => integrate(root, id));
      else if (next.action === "run") {
        for (const item of next.assignments) {
          const unit = claim(root, item.id);
          for (const id of unit.tasks) {
            commit(unit.workspace, `src/${id}/x.mjs`);
            finishTask(root, id, done());
          }
        }
      } else break;
    }
    const validate = nextStep(root);
    assert.equal(validate.action, "validate", JSON.stringify(validate));
    const state = loadPlan(root);
    assert.deepEqual(new Set(Object.values(planStatus(root).stages)), new Set(["integrated"]));

    const body = prBody(root, "B1");
    for (const line of ["Closes #258", "Closes #259", "Closes #260", "Closes #257"]) assert.ok(body.includes(line), line);
    assert.match(body, /#171 \| Dashboard \| completed before this delivery/);
    markDelivered(root, "B1", { pr: "https://example.test/o/r/pull/7" });
    markDelivered(root, "B1", { pr: "#7" }); // the same pull request again after a fix
    assert.throws(() => markDelivered(root, "B1", { pr: "8" }), /already has pull request/);
    git(root, "merge", "-q", "--no-ff", "-m", "Merge #7", branch);
    const landed = markLanded(root, "B1");
    assert.deepEqual(landed.closeIssues.sort(), ["#257", "#258", "#259", "#260"]);
    assert.match(landed.how, /never close or resolve one yourself/, "DeliveryIQ reports open issues; it does not close them");
    assert.deepEqual(new Set(Object.values(planStatus(root).stages)), new Set(["delivered"]));
    assert.equal(state.parent.branch, "feature/issue-257");
    assert.ok(workspace);
  } finally {
    cleanup(root);
  }
});

test("parent mode: an unfinished sub-issue keeps the parent open, and capacity is checked before planning", () => {
  const root = repo();
  try {
    const parent = { ref: "o/r#300", title: "Parent" };
    assert.throws(() => createPlan(root, { parent, tasks: [task("1", { criteria: Array.from({ length: 51 }, (_, index) => `c${index}`) })] }, { mode: "parent" }), /contract holds 50/);
    const { workspace } = (createPlan(root, { parent, tasks: [task("301", { source: "o/r#301" }), task("302", { source: "o/r#302" })] }, { mode: "parent", branch: "epic/300" }), startBatch(root, "B1"));
    assert.equal(loadPlan(root).batches[0].branch, "epic/300");
    claim(root, nextStep(root).assignments[0].id);
    commit(workspace, "src/301/x.mjs");
    finishTask(root, "301", done());
    finishTask(root, "302", { status: "blocked", summary: "needs a product decision", category: "requirements", signature: "r:decision" });
    const body = prBody(root, "B1");
    assert.match(body, /Closes o\/r#301/);
    assert.match(body, /Part of o\/r#300/);
    assert.doesNotMatch(body, /Closes o\/r#300|Closes o\/r#302/);
    assert.match(body, /Refs o\/r#302/);
    assert.doesNotMatch(body, /Fixes/);
  } finally {
    cleanup(root);
  }
});

test("parent mode with Azure DevOps work items references AB# and uses the Azure Boards keyword", () => {
  const root = repo();
  try {
    createPlan(root, { parent: { ref: "AB#10", title: "Epic" }, tasks: [task("AB-13", { source: "AB#13" })] }, { mode: "parent" });
    const { workspace, branch } = startBatch(root, "B1");
    assert.equal(branch, "feature/issue-10");
    claim(root, nextStep(root).assignments[0].id);
    commit(workspace, "src/AB-13/x.mjs");
    finishTask(root, "AB-13", done());
    const body = prBody(root, "B1");
    assert.match(body, /Fixes AB#13/);
    assert.match(body, /Fixes AB#10/);
    assert.doesNotMatch(body, /Closes AB#/);
  } finally {
    cleanup(root);
  }
});
