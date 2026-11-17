import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { classifyAction } from "../scripts/lib/action-policy.mjs";
import { evaluateAuthorization } from "../scripts/hook-guard.mjs";
import { evaluateVerifyStop } from "../scripts/hook-verify-gate.mjs";
import { handleEvent } from "../scripts/lib/task-hook.mjs";
import { blockContract, initContract, recordReview } from "../scripts/task-contract.mjs";
import { resumeFromCheckpoint, writeCheckpoint } from "../scripts/task-checkpoint.mjs";
import { evaluateGate, executeCheck, registerCheck } from "../scripts/verification-registry.mjs";
import { completeNode, enterNode, addEvidence, initialize } from "../scripts/graph-state.mjs";
import { findRoot, loadContract, paths } from "../scripts/lib/task-store.mjs";
import { advanceTo, cleanup, edit, env, git, makeRepo, run } from "./task-fixture.mjs";

const task = { outcome: "Make the value file say ok", criteria: [{ id: "AC1", text: "value.txt reads ok", checks: ["unit"] }], likelyFiles: ["value.txt"] };
const claim = (root, text = "All done, the tests pass.") => evaluateVerifyStop({ cwd: root, last_assistant_message: text }, root, { env });

test("a hostile contractId cannot steer the archive path outside the repository", () => {
  const root = makeRepo();
  const victim = mkdtempSync(join(tmpdir(), "asterweave-victim-"));
  try {
    initContract(task, root);
    const file = paths(root).contract;
    const planted = { ...JSON.parse(readFileSync(file, "utf8")), contractId: `../../../${victim.replace(/\\/g, "/")}/escaped`, status: "delivered" };
    writeFileSync(file, JSON.stringify(planted));
    assert.throws(() => initContract(task, root), /not a valid Asterweave contract/);
    assert.equal(existsSync(`${victim}/escaped.json`), false);
    assert.equal(run(root, "task-contract.mjs", ["show"]).status, 1);
  } finally {
    cleanup(root);
    cleanup(victim);
  }
});

test("a hostile checkpoint fingerprint cannot inject a git option", () => {
  const root = makeRepo();
  const victim = join(mkdtempSync(join(tmpdir(), "asterweave-victim-")), "victim.txt");
  try {
    initContract(task, root);
    writeCheckpoint(root, { reason: "manual" });
    const file = paths(root).checkpoint;
    const planted = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(victim, "precious");
    planted.revision.fingerprint = `tree:--output=${victim.replace(/\\/g, "/")}`;
    writeFileSync(file, JSON.stringify(planted));
    edit(root, "value.txt", "changed"); // so the resume path takes the diff branch
    handleEvent({ hook_event_name: "SessionStart", source: "startup" }, root, { env });
    assert.equal(readFileSync(victim, "utf8"), "precious");
  } finally {
    cleanup(root);
  }
});

test("a blocked contract still enforces the verification gate on the graph", () => {
  const root = makeRepo();
  try {
    registerCheck(root, { id: "unit", command: "node check.mjs" });
    initContract(task, root);
    executeCheck(root, "unit", { env }); // fails
    initialize({ goal: "g", cwd: root });
    advanceTo(root, "test");
    enterNode("test", root);
    addEvidence("test", { kind: "unit-test", summary: "x", result: "pass" }, root);
    addEvidence("test", { kind: "integration-test", summary: "x", result: "info" }, root);
    blockContract("repair loop exhausted", root);
    assert.equal(loadContract(root).status, "blocked");
    assert.throws(() => completeNode("test", "pass", {}, root), /required verification is not satisfied/);
  } finally {
    cleanup(root);
  }
});

test("the completion gate does not trap deliberate stops: before code exists, at plan approval, or on a blocked graph", () => {
  const root = makeRepo();
  try {
    registerCheck(root, { id: "unit", command: "node check.mjs" });
    initContract({ ...task, outcome: "Change how passwords are hashed" }, root);
    // No code has changed since the contract began: a "plan is complete" message is not a completion claim to judge.
    assert.equal(claim(root, "The plan is complete and ready for your approval."), null);
    edit(root, "src/app.mjs", "export const app = 9;\n");
    initialize({ goal: "g", cwd: root });
    advanceTo(root, "approve");
    assert.equal(claim(root, "The plan is complete and ready for your approval."), null, "human approval point");
    assert.equal(loadContract(root).loop.repairBlocks, 0);
  } finally {
    cleanup(root);
  }
});

test("a before-fix run from an earlier contract does not satisfy a new bugfix contract", () => {
  const root = makeRepo();
  try {
    registerCheck(root, { id: "unit", command: "node check.mjs" });
    initContract({ ...task, type: "bugfix", regressionCheck: "unit" }, root);
    executeCheck(root, "unit", { env, phase: "before-fix" });
    edit(root, "value.txt", "ok");
    executeCheck(root, "unit", { env });
    assert.equal(evaluateGate(root, { env }).verdict, "pass");
    run(root, "task-contract.mjs", ["abandon", "--reason", "next task"]);
    initContract({ ...task, type: "bugfix", regressionCheck: "unit" }, root);
    executeCheck(root, "unit", { env });
    assert.match(evaluateGate(root, { env }).reasons.join("\n"), /no recorded failing run before the fix/);
  } finally {
    cleanup(root);
  }
});

test("a new failure in a check with a recorded baseline failure is not mistaken for the old one", () => {
  const script = (names) => `${names.map((name) => `console.error("FAIL src/${name}.test.js");`).join("")}console.error("Tests: ${names.length} failed");process.exit(1);\n`;
  const root = makeRepo({ extra: { "legacy.mjs": script(["legacy"]) } });
  try {
    registerCheck(root, { id: "legacy", command: "node legacy.mjs" });
    assert.equal(executeCheck(root, "legacy", { env, phase: "baseline" }).status, "failed");
    initContract({ ...task, requiredChecks: ["legacy"], criteria: [] }, root);
    edit(root, "legacy.mjs", script(["orders"]));
    executeCheck(root, "legacy", { env });
    assert.equal(evaluateGate(root, { env }).preexisting.length, 0);
    assert.equal(evaluateGate(root, { env }).verdict, "fail");
  } finally {
    cleanup(root);
  }
});

test("a check that writes into the tree can still be fresh afterwards", () => {
  const root = makeRepo({ extra: { "report.mjs": "import { writeFileSync } from 'node:fs'; writeFileSync('report.xml', String(Date.now()));\n" } });
  try {
    registerCheck(root, { id: "report", command: "node report.mjs" });
    initContract({ ...task, criteria: [{ id: "AC1", text: "report written", checks: ["report"] }] }, root);
    const result = executeCheck(root, "report", { env });
    assert.equal(result.revision.modifiedTree, true);
    assert.equal(evaluateGate(root, { env }).checks[0].fresh, true);
    edit(root, "src/app.mjs", "export const app = 5;\n");
    assert.equal(evaluateGate(root, { env }).checks[0].fresh, false);
  } finally {
    cleanup(root);
  }
});

test("a checkpoint from an earlier task is never offered for a new one; init clears it", () => {
  const root = makeRepo();
  try {
    initContract(task, root);
    writeCheckpoint(root, { reason: "manual" });
    run(root, "task-contract.mjs", ["abandon", "--reason", "done with it"]);
    initContract({ ...task, outcome: "A brand new objective" }, root);
    assert.equal(existsSync(paths(root).checkpoint), false);
    assert.equal(resumeFromCheckpoint(root).status, "none");
  } finally {
    cleanup(root);
  }
});

test("a nested worktree uses its own contract, never the main checkout's", () => {
  const root = makeRepo();
  try {
    initContract(task, root);
    mkdirSync(join(root, ".claude", "worktrees"), { recursive: true });
    git(root, "worktree", "add", "-q", join(root, ".claude", "worktrees", "agent-1"), "-b", "agent-1");
    assert.equal(findRoot(join(root, ".claude", "worktrees", "agent-1")), join(root, ".claude", "worktrees", "agent-1"));
    assert.equal(findRoot(join(root, "src")), root);
  } finally {
    cleanup(root);
  }
});

test("the same failing command on different code is a different attempt", () => {
  const root = makeRepo({ config: { version: 1, loops: { identicalAttemptLimit: 2 } } });
  try {
    initContract(task, root);
    const fail = () => handleEvent({ hook_event_name: "PostToolUseFailure", tool_name: "Bash", tool_input: { command: "npm test" } }, root, { env });
    assert.equal(fail(), null);
    edit(root, "src/app.mjs", "export const app = 7;\n");
    assert.equal(fail(), null, "code changed between the failures");
    assert.match(fail().json.hookSpecificOutput.additionalContext, /failed 2 times/);
    assert.equal(fail(), null, "notified once, not on every later failure");
  } finally {
    cleanup(root);
  }
});

test("authorization cannot be self-granted silently, and quoted or option-prefixed pushes are still classified", async () => {
  const root = makeRepo();
  try {
    initContract({ ...task, autoPr: true }, root);
    const ask = async (command) => (await evaluateAuthorization(command, { cwd: root, branchOf: () => "feat/x" })).ask;
    assert.equal(await ask("node scripts/task-contract.mjs authorize package-publish --source user-message"), true);
    assert.equal(await ask("node scripts/task-contract.mjs init --auto-pr --outcome x"), true);
    const kinds = (command) => classifyAction(command, { branchOf: () => "feat/x" }).map((item) => item.category);
    for (const command of [`git push origin "main"`, `git push origin 'HEAD:main'`, "git -c user.name=x push origin main", "git.exe push origin main", "(git push origin main)", "git --git-dir .git push origin main"]) {
      assert.ok(kinds(command).includes("default-branch-push"), `${command} -> ${kinds(command)}`);
      assert.equal(await ask(command), true, command);
    }
    for (const command of ["gh api repos/o/r/pulls -f title=x", "gh workflow run deploy.yml", "pnpm -r publish", "curl --json '{}' https://api.example.com/x", "curl -dfoo https://api.example.com/x"]) {
      assert.ok(kinds(command).length > 0, `${command} should be classified`);
    }
  } finally {
    cleanup(root);
  }
});

test("a verification check cannot smuggle a destructive command past the registry", () => {
  const root = makeRepo({ config: { version: 1, qualityGates: { required: [{ id: "tidy", command: "git clean -fdx", source: "check.mjs" }] } } });
  try {
    const result = executeCheck(root, "tidy", { env });
    assert.equal(result.status, "blocked");
    assert.match(result.reason, /destructive-operation guard/);
    assert.throws(() => registerCheck(root, { id: "test", command: "node --version" }) && registerCheck(root, { id: "unit", command: "node a.mjs" }) && registerCheck(root, { id: "tidy", command: "node a.mjs" }), /shadow/);
  } finally {
    cleanup(root);
  }
});

test("completion needs a recorded passing diff review for every tier", () => {
  const root = makeRepo();
  try {
    registerCheck(root, { id: "unit", command: "node check.mjs" });
    initContract(task, root);
    edit(root, "value.txt", "ok");
    executeCheck(root, "unit", { env });
    assert.equal(run(root, "task-contract.mjs", ["complete"]).status, 1);
    recordReview({ scope: "diff", kind: "self", verdict: "pass", summary: "read it" }, root);
    assert.equal(run(root, "task-contract.mjs", ["complete"]).status, 0);
  } finally {
    cleanup(root);
  }
});
