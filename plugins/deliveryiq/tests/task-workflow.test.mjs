import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";

import { advanceTo, cleanup, edit, git, makeRepo, run, withMode } from "./task-fixture.mjs";
import { paths } from "../scripts/lib/task-store.mjs";

const contractInput = {
  outcome: "Make the value file say ok",
  scenario: "A maintainer runs the unit check and it passes",
  type: "bugfix",
  regressionCheck: "unit",
  scope: ["value.txt"],
  nonGoals: ["Changing the checker"],
  criteria: [{ id: "AC1", text: "value.txt reads ok", checks: ["unit"] }],
  likelyFiles: ["value.txt"],
  assumptions: ["Only value.txt feeds the check"],
};

const graph = (root, ...args) => run(root, "graph-state.mjs", args);
const contract = (root, ...args) => run(root, "task-contract.mjs", args);
const registry = (root, ...args) => run(root, "verification-registry.mjs", args);

test("end to end through the CLI entry points: contract, plan review, auto-approval, verification, final evidence", () => {
  const root = makeRepo();
  try {
    // 1. Contract: normalized, persisted, lightweight because it is low risk and small.
    assert.equal(registry(root, "register", "--id", "unit", "--command", "node check.mjs").status, 0);
    const init = run(root, "task-contract.mjs", ["init", "--file", "-"], JSON.stringify(contractInput));
    assert.equal(init.status, 0, init.stderr);
    assert.equal(init.json.path, "lightweight");
    assert.equal(init.json.gates.planApproval, "auto");
    assert.deepEqual(init.json.authorizedActions, []);

    // 2. Explore -> Plan -> Review plan; the challenge node is skipped only because the contract is lightweight.
    assert.equal(graph(root, "init", "--goal", contractInput.outcome).status, 0);
    advanceTo(root, "challenge");
    const skipped = graph(root, "skip", "challenge", "--reason", "low risk, one file");
    assert.equal(skipped.status, 0, skipped.stderr);
    assert.equal(graph(root, "enter", "plan").status, 0);
    assert.equal(graph(root, "evidence", "plan", "--kind", "plan", "--summary", "edit value.txt only", "--result", "pass").status, 0);

    // Approval needs a recorded, passing plan review. The reviewer label is honest: this one is a self-review.
    assert.equal(graph(root, "complete", "plan", "pass").status, 0);
    const early = graph(root, "approve", "--auto", "--reviewer", "local-fallback", "--summary", "plan reviewed");
    assert.notEqual(early.status, 0);
    assert.match(early.stderr, /plan-review/);
    assert.equal(graph(root, "evidence", "plan", "--kind", "plan-review", "--summary", "local fallback review: scope matches contract", "--result", "pass").status, 0);
    assert.equal(contract(root, "review", "--scope", "plan", "--kind", "self", "--verdict", "pass", "--summary", "scope matches").status, 0);
    const mislabeled = graph(root, "approve", "--auto", "--reviewer", "independent", "--summary", "claims independence");
    assert.match(mislabeled.stderr, /self-review; it cannot be labeled independent/);
    const approved = graph(root, "approve", "--auto", "--reviewer", "local-fallback", "--summary", "plan reviewed within scope");
    assert.equal(approved.status, 0, approved.stderr);
    assert.equal(approved.json.approvals[0].mode, "auto");
    assert.equal(approved.json.approvals[0].by, "auto:local-fallback");
    assert.equal(approved.json.currentNode, "implement");

    // 3. Implement (the defect is still present), then regression-test it BEFORE fixing.
    assert.equal(graph(root, "enter", "implement").status, 0);
    const before = registry(root, "run", "unit", "--phase", "before-fix");
    assert.equal(before.status, 0, "a before-fix run is expected to fail, which is what exits 0");
    assert.equal(before.json[0].status, "failed");
    edit(root, "value.txt", "ok");
    assert.equal(graph(root, "evidence", "implement", "--kind", "change", "--summary", "value.txt -> ok", "--result", "pass").status, 0);
    assert.equal(graph(root, "complete", "implement", "pass").status, 0);

    // 4. Verify: nothing has been run since the fix, so the test node cannot pass on assertion alone.
    assert.equal(graph(root, "enter", "test").status, 0);
    graph(root, "evidence", "test", "--kind", "unit-test", "--summary", "node check.mjs", "--result", "pass");
    graph(root, "evidence", "test", "--kind", "integration-test", "--summary", "not applicable: single-file project", "--result", "info");
    const blocked = graph(root, "complete", "test", "pass");
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /unit: stale|unit: never run/);

    const ran = registry(root, "run", "--required");
    assert.equal(ran.status, 0);
    assert.equal(ran.json[0].status, "passed");
    assert.equal(graph(root, "complete", "test", "pass").status, 0);

    // 5. Changing code after verification invalidates it; acceptance cannot pass until re-verified.
    assert.equal(graph(root, "enter", "verify").status, 0);
    graph(root, "evidence", "verify", "--kind", "acceptance", "--summary", "AC1 observed", "--result", "pass");
    edit(root, "src/app.mjs", "export const app = 2;\n");
    const stale = graph(root, "complete", "verify", "pass");
    assert.match(stale.stderr, /stale|recorded on different code/);
    assert.equal(registry(root, "run", "--required").status, 0);
    // The acceptance evidence was about the old code too: it is re-observed and recorded again.
    assert.notEqual(graph(root, "complete", "verify", "pass").status, 0);
    graph(root, "evidence", "verify", "--kind", "acceptance", "--summary", "AC1 observed again", "--result", "pass");
    assert.equal(graph(root, "complete", "verify", "pass").status, 0);

    // 6. Review diff -> final evidence. A self-review is allowed for this tier but is labeled as one.
    assert.equal(graph(root, "enter", "review").status, 0);
    graph(root, "evidence", "review", "--kind", "code-review", "--summary", "self-review of the full diff", "--result", "pass");
    graph(root, "evidence", "review", "--kind", "security-review", "--summary", "no trust boundary touched", "--result", "pass");
    assert.equal(graph(root, "complete", "review", "pass").status, 0);
    assert.equal(contract(root, "review", "--scope", "diff", "--kind", "self", "--verdict", "pass", "--summary", "read every touched file").status, 0);
    const done = contract(root, "complete");
    assert.equal(done.status, 0, done.stderr);
    assert.equal(done.json.status, "delivered");

    const report = contract(root, "report");
    assert.match(report.stdout, /Verification verdict: \*\*pass\*\*/);
    assert.match(report.stdout, /AC1: value.txt reads ok — unit=passed/);
    assert.match(report.stdout, /plan review, SELF-REVIEW/);
    assert.match(report.stdout, /diff review, SELF-REVIEW/);
    assert.ok(existsSync(paths(root).events));
  } finally {
    cleanup(root);
  }
});

test("in supervised mode a high-risk task can neither skip ceremony nor auto-approve its own plan", () => withMode("supervised", () => {
  const root = makeRepo();
  try {
    const input = { outcome: "Rotate how session tokens are signed", criteria: [{ id: "AC1", text: "tokens verify", checks: ["unit"] }], likelyFiles: ["src/auth/sign.mjs"] };
    const init = run(root, "task-contract.mjs", ["init", "--file", "-"], JSON.stringify(input));
    assert.equal(init.json.risk.tier, "high");
    assert.equal(init.json.path, "full");
    assert.equal(init.json.gates.planApproval, "human");

    graph(root, "init", "--goal", input.outcome);
    advanceTo(root, "challenge");
    assert.match(graph(root, "skip", "challenge", "--reason", "trust me").stderr, /cannot be skipped/);
    graph(root, "enter", "challenge");
    // Approval by a person still works exactly as before.
    graph(root, "evidence", "challenge", "--kind", "requirements", "--summary", "clear", "--result", "pass");
    graph(root, "complete", "challenge", "pass");
    graph(root, "enter", "plan");
    graph(root, "evidence", "plan", "--kind", "plan", "--summary", "p", "--result", "pass");
    graph(root, "evidence", "plan", "--kind", "plan-review", "--summary", "reviewed", "--result", "pass");
    graph(root, "complete", "plan", "pass");
    const refused = graph(root, "approve", "--auto", "--reviewer", "independent", "--summary", "auto");
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /not allowed for this task[\s\S]*Ask the user/);
    const human = graph(root, "approve", "--by", "user", "--summary", "approved plan revision 1");
    assert.equal(human.status, 0, human.stderr);
    assert.equal(human.json.approvals[0].mode, "human");
  } finally {
    cleanup(root);
  }
}));

test("without a task contract the delivery graph behaves exactly as before", () => {
  const root = makeRepo();
  try {
    graph(root, "init", "--goal", "legacy flow");
    advanceTo(root, "test");
    graph(root, "enter", "test");
    graph(root, "evidence", "test", "--kind", "unit-test", "--summary", "ok", "--result", "pass");
    graph(root, "evidence", "test", "--kind", "integration-test", "--summary", "ok", "--result", "pass");
    assert.equal(graph(root, "complete", "test", "pass").status, 0);
    assert.match(graph(root, "approve", "--auto", "--reviewer", "independent", "--summary", "x").stderr, /Approval is not current|needs an active task contract/);
    git(root, "status", "--short");
  } finally {
    cleanup(root);
  }
});
