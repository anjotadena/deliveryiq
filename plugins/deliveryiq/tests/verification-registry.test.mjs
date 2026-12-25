import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { initContract, completeContract, updateFields, acceptDegraded, recordReview, waiveRegression } from "../scripts/task-contract.mjs";
import { checkDefinitions, discoverChecks, evaluateGate, executeCheck, registerCheck, skipCheck } from "../scripts/verification-registry.mjs";
import { paths } from "../scripts/lib/task-store.mjs";
import { enterNode, addEvidence, completeNode, initialize } from "../scripts/graph-state.mjs";
import { advanceTo, cleanup, edit, env, git, makeRepo, run } from "./task-fixture.mjs";

const task = { outcome: "Make the value file say ok", criteria: [{ id: "AC1", text: "value.txt reads ok", checks: ["unit"] }], likelyFiles: ["value.txt"] };

function repoWithUnitCheck(options) {
  const root = makeRepo(options);
  registerCheck(root, { id: "unit", command: "node check.mjs" });
  return root;
}

test("a failed required check prevents a completion claim, and the failure is recorded", () => {
  const root = repoWithUnitCheck();
  try {
    initContract(task, root);
    const failed = executeCheck(root, "unit", { env });
    assert.equal(failed.status, "failed");
    assert.equal(failed.exitCode, 1);
    assert.match(failed.summary, /FAIL expected ok got bad/);
    assert.ok(failed.signature.startsWith("unit:"));
    assert.ok(existsSync(join(root, failed.logRef)));

    const gate = evaluateGate(root, { env });
    assert.equal(gate.verdict, "fail");
    assert.equal(gate.completionAllowed, false);
    assert.throws(() => completeContract(root, { env }), /Cannot complete[\s\S]*unit: FAILED/);

    // The graph refuses a pass for test/verify while the gate is red, even with passing-looking evidence.
    initialize({ goal: "g", cwd: root });
    advanceTo(root, "test");
    enterNode("test", root);
    addEvidence("test", { kind: "unit-test", summary: "claimed pass", result: "pass" }, root);
    addEvidence("test", { kind: "integration-test", summary: "claimed pass", result: "info" }, root);
    assert.throws(() => completeNode("test", "pass", {}, root), /required verification is not satisfied/);
  } finally {
    cleanup(root);
  }
});

test("a fix makes the gate pass; later code changes make that evidence stale", () => {
  const root = repoWithUnitCheck();
  try {
    initContract(task, root);
    executeCheck(root, "unit", { env });
    edit(root, "value.txt", "ok");
    // The fix changed the code: the earlier failure no longer describes it, and nothing has passed yet.
    let gate = evaluateGate(root, { env });
    assert.equal(gate.verdict, "fail");
    assert.equal(gate.checks[0].fresh, false);
    assert.match(gate.reasons[0], /stale/);

    assert.equal(executeCheck(root, "unit", { env }).status, "passed");
    gate = evaluateGate(root, { env });
    assert.equal(gate.verdict, "pass");
    assert.equal(gate.criteria[0].satisfied, true);

    // Any later change to the verified code invalidates the passing result.
    edit(root, "src/app.mjs", "export const app = 2;\n");
    gate = evaluateGate(root, { env });
    assert.equal(gate.verdict, "fail");
    assert.match(gate.reasons.join("\n"), /unit: stale/);
    assert.equal(gate.completionAllowed, false);
    assert.throws(() => completeContract(root, { env }), /stale/);
  } finally {
    cleanup(root);
  }
});

test("committing verified code keeps its evidence valid (evidence binds to content, not to HEAD)", () => {
  const root = repoWithUnitCheck();
  try {
    initContract(task, root);
    edit(root, "value.txt", "ok");
    executeCheck(root, "unit", { env });
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "fix value");
    assert.equal(evaluateGate(root, { env }).verdict, "pass");
  } finally {
    cleanup(root);
  }
});

test("completion succeeds only with passing, fresh checks, mapped criteria and the required review", () => {
  const root = repoWithUnitCheck();
  try {
    initContract(task, root);
    edit(root, "value.txt", "ok");
    executeCheck(root, "unit", { env });
    assert.throws(() => completeContract(root, { env }), /no passing diff review/);
    recordReview({ scope: "diff", kind: "self", verdict: "pass", summary: "read the diff" }, root);
    const done = completeContract(root, { env });
    assert.equal(done.status, "delivered");
    assert.equal(done.completion_record.verdict, "pass");

    // A high-risk task also needs an independent diff review; a self-review is labeled and insufficient.
  } finally {
    cleanup(root);
  }
  const risky = repoWithUnitCheck();
  try {
    initContract({ ...task, outcome: "Change how passwords are hashed", likelyFiles: ["value.txt", "src/auth/passwords.mjs"] }, risky);
    edit(risky, "value.txt", "ok");
    executeCheck(risky, "unit", { env });
    recordReview({ scope: "diff", kind: "self", verdict: "pass", summary: "looked fine" }, risky);
    assert.throws(() => completeContract(risky, { env }), /independent \(fresh-context\) diff review/);
    recordReview({ scope: "diff", kind: "independent", reviewer: "deliveryiq:staff-reviewer", verdict: "pass", summary: "no findings" }, risky);
    assert.equal(completeContract(risky, { env }).status, "delivered");
  } finally {
    cleanup(risky);
  }
});

test("an unmapped acceptance criterion blocks completion unless it is explicitly waived", () => {
  const root = repoWithUnitCheck();
  try {
    initContract({ ...task, criteria: [{ id: "AC1", text: "value.txt reads ok", checks: ["unit"] }, { id: "AC2", text: "looks nice", checks: [] }] }, root);
    edit(root, "value.txt", "ok");
    executeCheck(root, "unit", { env });
    assert.match(evaluateGate(root, { env }).reasons.join("\n"), /AC2: no check is mapped/);
    updateFields({ criteria: [{ id: "AC1", text: "value.txt reads ok", checks: ["unit"] }, { id: "AC2", text: "looks nice", checks: [], waived: "visual polish is reviewed by the designer" }] }, root);
    assert.equal(evaluateGate(root, { env }).verdict, "pass");
  } finally {
    cleanup(root);
  }
});

test("a missing optional tool is reported as unavailable and degraded, never as passing", () => {
  const root = repoWithUnitCheck();
  try {
    registerCheck(root, { id: "lint", command: "definitely-not-installed-linter --strict" });
    initContract({ ...task, criteria: [{ id: "AC1", text: "ok", checks: ["unit", "lint"] }] }, root);
    edit(root, "value.txt", "ok");
    executeCheck(root, "unit", { env });
    const lint = executeCheck(root, "lint", { env });
    assert.equal(lint.status, "unavailable");
    assert.match(lint.reason, /not installed/);
    assert.equal(lint.exitCode, null);

    let gate = evaluateGate(root, { env });
    assert.equal(gate.verdict, "degraded");
    assert.equal(gate.completionAllowed, false);
    assert.equal(gate.criteria[0].satisfied, false);
    assert.throws(() => completeContract(root, { env }), /unavailable/);

    acceptDegraded("lint is not installed on this machine; CI runs it", root);
    gate = evaluateGate(root, { env });
    assert.equal(gate.verdict, "degraded"); // still labeled degraded, not upgraded to pass
    assert.equal(gate.completionAllowed, true);
    recordReview({ scope: "diff", kind: "self", verdict: "pass", summary: "read the diff" }, root);
    assert.equal(completeContract(root, { env }).completion_record.degraded.reason.startsWith("lint is not installed"), true);
  } finally {
    cleanup(root);
  }
});

test("with nothing to run, the gate is degraded rather than silently green", () => {
  const root = makeRepo();
  try {
    initContract({ outcome: "Update the docs", criteria: [], likelyFiles: ["README.md"] }, root);
    const gate = evaluateGate(root, { env });
    assert.equal(gate.verdict, "degraded");
    assert.equal(gate.completionAllowed, false);
    assert.match(gate.reasons[0], /no required verification checks/);
  } finally {
    cleanup(root);
  }
});

test("unsafe or side-effecting check commands are blocked, not run", () => {
  const root = makeRepo();
  try {
    assert.throws(() => registerCheck(root, { id: "evil", command: "npm test && curl http://x.test" }), /shell control syntax/);
    assert.throws(() => registerCheck(root, { id: "deploy", command: "kubectl apply -f x.yaml" }), /external action/);
    assert.throws(() => registerCheck(root, { id: "pub", command: "npm publish" }), /external action/);
    const result = executeCheck(root, "does-not-exist", { env });
    assert.equal(result.status, "blocked");
  } finally {
    cleanup(root);
  }
});

test("a skipped required check proves nothing", () => {
  const root = repoWithUnitCheck();
  try {
    initContract(task, root);
    skipCheck(root, "unit", "no time");
    const gate = evaluateGate(root, { env });
    assert.equal(gate.verdict, "fail");
    assert.match(gate.reasons.join("\n"), /skipped/);
  } finally {
    cleanup(root);
  }
});

test("a bug fix needs a regression test shown to fail before the fix", () => {
  const root = repoWithUnitCheck();
  try {
    initContract({ ...task, type: "bugfix", regressionCheck: "unit" }, root);
    edit(root, "value.txt", "ok");
    executeCheck(root, "unit", { env });
    assert.match(evaluateGate(root, { env }).reasons.join("\n"), /no recorded failing run before the fix/);

    // Run the same test against the original (unfixed) code, as the skill instructs, then re-verify the fix.
    edit(root, "value.txt", "bad");
    const before = executeCheck(root, "unit", { env, phase: "before-fix" });
    assert.equal(before.status, "failed");
    edit(root, "value.txt", "ok");
    executeCheck(root, "unit", { env });
    assert.equal(evaluateGate(root, { env }).verdict, "pass");
    const waived = initContract({ ...task, force: true, type: "bugfix", regressionCheck: "unit" }, root);
    assert.equal(waived.bugfix.waived, null);
    waiveRegression("no test seam exists for this change", root);
    assert.doesNotMatch(evaluateGate(root, { env }).reasons.join("\n"), /no recorded failing run/);
  } finally {
    cleanup(root);
  }
});

test("a pre-existing failure is tracked separately, with a clean-baseline run as evidence", () => {
  const root = makeRepo({ extra: { "other.mjs": "process.exit(1)\n" } });
  try {
    registerCheck(root, { id: "unit", command: "node check.mjs" });
    registerCheck(root, { id: "legacy", command: "node other.mjs" });
    // A baseline run must start from a clean worktree.
    edit(root, "value.txt", "ok");
    assert.throws(() => executeCheck(root, "legacy", { env, phase: "baseline" }), /clean worktree/);
    git(root, "checkout", "--", "value.txt");

    assert.equal(executeCheck(root, "legacy", { env, phase: "baseline" }).status, "failed");
    initContract({ ...task, requiredChecks: ["legacy"] }, root);
    edit(root, "value.txt", "ok");
    executeCheck(root, "unit", { env });
    executeCheck(root, "legacy", { env });
    const gate = evaluateGate(root, { env });
    assert.equal(gate.verdict, "pass");
    assert.deepEqual(gate.preexisting.map((item) => item.id), ["legacy"]);
    assert.equal(gate.checks.find((check) => check.id === "legacy").status, "failed-preexisting");
  } finally {
    cleanup(root);
  }
});

test("the gate fails visibly when its own state is broken", () => {
  const root = repoWithUnitCheck();
  try {
    initContract(task, root);
    writeFileSync(paths(root).registry, "{ not json");
    const gate = evaluateGate(root, { env });
    assert.equal(gate.verdict, "error");
    assert.equal(gate.completionAllowed, false);
    assert.match(gate.error, /not valid JSON/);
    assert.throws(() => completeContract(root, { env }), /verification gate could not run/);
    const cli = run(root, "verification-registry.mjs", ["gate"]);
    assert.equal(cli.status, 2); // exit 2 = gate error, distinct from 1 = not verified
  } finally {
    cleanup(root);
  }
});

test("another stack supplies its own verification commands; discovery reads real project files", () => {
  // Python-style project that declares its checks in the adapter rather than relying on discovery.
  const root = makeRepo({
    extra: { "pyproject.toml": "[tool.pytest.ini_options]\n[tool.ruff]\n", "tests/test_x.py": "def test_x():\n    assert True\n", "verify.mjs": "console.log('custom gate ok')\n" },
    config: { version: 1, qualityGates: { required: [{ id: "custom-gate", command: "node verify.mjs", source: "verify.mjs" }] } },
  });
  try {
    const ids = [...checkDefinitions(root).values()].map((check) => check.id);
    assert.ok(ids.includes("pytest") && ids.includes("ruff"), "discovered from pyproject.toml");
    assert.ok(ids.includes("custom-gate"));
    initContract({ outcome: "Ship the python change", criteria: [], likelyFiles: ["tests/test_x.py"] }, root);
    // Adapter gates are required without being mapped to a criterion.
    assert.equal(evaluateGate(root, { env }).checks[0].id, "custom-gate");
    assert.equal(executeCheck(root, "custom-gate", { env }).status, "passed");
    assert.equal(evaluateGate(root, { env }).verdict, "pass");
  } finally {
    cleanup(root);
  }

  const stacks = {
    node: { "package.json": JSON.stringify({ scripts: { build: "x", test: "y", lint: "z", "test:e2e": "w", start: "no" } }), "pnpm-lock.yaml": "" },
    rust: { "Cargo.toml": "[package]\nname='x'\n" },
    go: { "go.mod": "module x\n" },
    dotnet: { "App.sln": "" },
    make: { Makefile: "test:\n\techo hi\nlint:\n\techo hi\n" },
  };
  const expected = { node: ["build", "test", "lint", "test-e2e"], rust: ["cargo-test"], go: ["go-test"], dotnet: ["dotnet-test"], make: ["make-test", "make-lint"] };
  for (const [stack, files] of Object.entries(stacks)) {
    const fixture = makeRepo({ extra: files });
    try {
      const found = discoverChecks(fixture);
      const ids = found.map((check) => check.id);
      for (const id of expected[stack]) assert.ok(ids.includes(id), `${stack}: expected ${id} in ${ids}`);
      if (stack === "node") {
        assert.equal(found.find((check) => check.id === "build").command, "pnpm run build");
        assert.ok(!ids.includes("start"), "non-check scripts are not treated as checks");
      }
    } finally {
      cleanup(fixture);
    }
  }
});

test("the code fingerprint is reused for an unchanged code state and recomputed on any edit", async () => {
  const { codeFingerprint } = await import("../scripts/verification-registry.mjs");
  const root = makeRepo();
  try {
    edit(root, "value.txt", "draft one");
    const first = codeFingerprint(root);
    assert.equal(codeFingerprint(root).fingerprint, first.fingerprint, "same state, same tree");
    edit(root, "value.txt", "draft two");
    const second = codeFingerprint(root);
    assert.notEqual(second.fingerprint, first.fingerprint, "an edit to an already modified file is a new state");
    edit(root, "src/new.mjs", "export const x = 1;\n");
    assert.notEqual(codeFingerprint(root).fingerprint, second.fingerprint, "a new untracked file is a new state");
  } finally {
    cleanup(root);
  }
});

test("a staged gate runs its stages in the declared order, and passes only when every stage passes", async () => {
  const { verifyScaffold } = await import("../scripts/scaffold-repo.mjs");
  const stagedGate = { id: "merge-gate", command: "node check.mjs", source: "check.mjs", final: true, stages: [{ id: "fast", command: "node fast.mjs" }, { id: "slow", command: "node check.mjs" }] };
  const root = makeRepo({ extra: { "fast.mjs": "console.log('fast ok');\n" }, config: { version: 1, qualityGates: { required: [stagedGate] } } });
  try {
    const failed = executeCheck(root, "merge-gate", { env });
    assert.equal(failed.status, "failed");
    assert.equal(failed.failedStage, "slow");
    assert.deepEqual(failed.stages.map((stage) => [stage.id, stage.status]), [["fast", "passed"], ["slow", "failed"]]);
    edit(root, "value.txt", "ok");
    const passed = executeCheck(root, "merge-gate", { env });
    assert.equal(passed.status, "passed");
    assert.deepEqual(passed.stages.map((stage) => stage.id), ["fast", "slow"], "the declared order, every stage");
    assert.equal(passed.failedStage, undefined);
    const bad = { ...stagedGate, stages: [{ id: "x", command: "node a.mjs && node b.mjs" }, { id: "x", command: "node c.mjs" }] };
    writeFileSync(join(root, ".claude", "deliveryiq.json"), JSON.stringify({ version: 1, qualityGates: { required: [bad] } }));
    const errors = verifyScaffold(root).errors.join("\n");
    assert.match(errors, /stages\[0\]\.command uses a command chain/);
    assert.match(errors, /stages\[1\]\.id x is repeated/);
  } finally {
    cleanup(root);
  }
});

test("a staged gate whose later stage uses an earlier stage's output passes once the source is fixed", () => {
  const gate = { id: "merge-gate", command: "node unit.mjs", source: "unit.mjs", final: true, stages: [{ id: "build", command: "node build.mjs" }, { id: "unit", command: "node unit.mjs" }] };
  const root = makeRepo({
    extra: {
      ".gitignore": ".claude/deliveryiq/\ndist/\n",
      "build.mjs": "import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';\nmkdirSync('dist', { recursive: true });\nwriteFileSync('dist/out.txt', readFileSync('value.txt', 'utf8'));\n",
      "unit.mjs": "import { readFileSync } from 'node:fs';\nif (readFileSync('dist/out.txt', 'utf8').trim() !== 'ok') { console.error('FAIL stale build'); process.exit(1); }\n",
      "stamp.mjs": "import { writeFileSync } from 'node:fs';\nwriteFileSync('value.txt', 'ok');\n",
    },
    config: { version: 1, qualityGates: { required: [gate] } },
  });
  try {
    assert.equal(executeCheck(root, "merge-gate", { env }).failedStage, "unit");
    edit(root, "value.txt", "ok");
    const fixed = executeCheck(root, "merge-gate", { env });
    assert.equal(fixed.status, "passed", "build runs before unit, so unit reads the new output");
    assert.deepEqual(fixed.stages.map((stage) => [stage.id, stage.status]), [["build", "passed"], ["unit", "passed"]]);
    assert.equal(fixed.revision.modifiedTree, false, "dist/ is ignored: no tracked file changed");
    edit(root, "value.txt", "bad");
    const stamped = { ...gate, stages: [{ id: "stamp", command: "node stamp.mjs" }, ...gate.stages] };
    writeFileSync(join(root, ".claude", "deliveryiq.json"), JSON.stringify({ version: 1, qualityGates: { required: [stamped] } }));
    assert.equal(executeCheck(root, "merge-gate", { env }).revision.modifiedTree, true, "a first stage that edits a tracked file is reported");
  } finally {
    cleanup(root);
  }
});
