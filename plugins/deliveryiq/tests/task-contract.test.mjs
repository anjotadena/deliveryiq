import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { classifyAction, decideAuthorization } from "../scripts/lib/action-policy.mjs";
import { evaluateAuthorization, runHook } from "../scripts/hook-guard.mjs";
import { initContract, authorize, classifyRisk, updateFields, addAssumption, supersede, startAttempt, endAttempt, recordCorrection, recordReview, validateContract, abandonContract } from "../scripts/task-contract.mjs";
import { loadContract, paths } from "../scripts/lib/task-store.mjs";
// Built at runtime so this file holds no token-shaped literal (the plugin validator scans every file).
const FAKE_TOKEN = ["ghp", "abcdefghijklmnopqrstuvwxyz0123456789"].join("_");

import { cleanup, makeRepo, withMode } from "./task-fixture.mjs";

const baseTask = { outcome: "Show the order reference on the order page", scenario: "A buyer opens an order and sees its reference", criteria: [{ id: "AC1", text: "Reference is rendered", checks: ["unit"] }], likelyFiles: ["src/app.mjs"] };

test("routine work proceeds: local checks, reads and local requests never ask", async () => {
  const root = makeRepo();
  try {
    initContract(baseTask, root);
    const routine = ["npm test", "node --test", "git status", "git diff --stat", "git log --oneline -5", "dotnet build", "curl http://localhost:3000/health", "curl -X POST http://127.0.0.1:8080/api/items -d '{}'", "git push origin --delete old"];
    for (const command of routine) assert.equal((await evaluateAuthorization(command, { cwd: root, branchOf: () => "feat/x" })).ask, false, command);
    // Uncertainty is recorded as an assumption and work continues; nothing here needed a question.
    const assumption = addAssumption({ text: "Totals are shown in the order currency", refs: ["src/app.mjs"] }, root);
    assert.equal(assumption.status, "current");
    assert.equal(loadContract(root).status, "active");
  } finally {
    cleanup(root);
  }
});

test("routine delivery actions run silently in autonomous mode; actions outside the task still ask", async () => {
  const root = makeRepo();
  try {
    initContract(baseTask, root);
    for (const command of ["git commit -m wip", "git push -u origin feat/x", "gh pr create --title t", "gh pr edit 5 --body b", "gh issue comment 7 --body done"]) {
      assert.equal((await evaluateAuthorization(command, { cwd: root, branchOf: () => "feat/x" })).ask, false, command);
    }
    for (const command of ["npm publish", "curl -X POST https://hooks.example.com/notify -d @body.json", "gh pr merge 5 --squash", "kubectl apply -f deploy.yaml", "cat .env", "git push origin main"]) {
      assert.equal((await evaluateAuthorization(command, { cwd: root, branchOf: () => "feat/x" })).ask, true, command);
    }
  } finally {
    cleanup(root);
  }
});

test("in supervised mode consequential actions are not authorized by default and the guard asks", () => withMode("supervised", async () => {
  const root = makeRepo();
  try {
    initContract(baseTask, root);
    const cases = {
      "git push origin feat/x": "branch-push",
      "gh pr create --title t": "pr-open",
      "npm publish": "package-publish",
      "curl -X POST https://hooks.example.com/notify -d @body.json": "network-send",
      "gh pr merge 5 --squash": "pr-merge",
      "kubectl apply -f deploy.yaml": "deploy",
      "psql postgres://u@prod-db.internal/app -c 'select 1'": "production-data",
      "cat .env": "credential-exposure",
    };
    for (const [command, category] of Object.entries(cases)) {
      const found = classifyAction(command, { branchOf: () => "feat/x" }).map((item) => item.category);
      assert.ok(found.includes(category), `${command} should classify as ${category}, got ${found}`);
      const decision = await evaluateAuthorization(command, { cwd: root, branchOf: () => "feat/x" });
      assert.equal(decision.ask, true, command);
    }
    assert.equal((await evaluateAuthorization("git commit -m wip", { cwd: root, branchOf: () => "feat/x" })).ask, false, "local commits are routine in supervised mode");
    const output = JSON.parse((await runHook(JSON.stringify({ cwd: root, tool_input: { command: "git push origin feat/x" } }))).stdout);
    assert.equal(output.hookSpecificOutput.permissionDecision, "ask");
    assert.match(output.hookSpecificOutput.permissionDecisionReason, /supervised mode/);
  } finally {
    cleanup(root);
  }
}));

test("a user grant is carried forward; the same operation is not asked about again", () => withMode("supervised", async () => {
  const root = makeRepo();
  try {
    initContract({ ...baseTask, authorize: "local-commit,branch-push", authorizeSource: "user-invocation" }, root);
    for (const command of ["git commit -m a", "git commit -m b", "git push -u origin feat/x"]) {
      assert.equal((await evaluateAuthorization(command, { cwd: root, branchOf: () => "feat/x" })).ask, false, command);
    }
    // Unrelated consequential actions still ask.
    assert.equal((await evaluateAuthorization("gh pr create", { cwd: root, branchOf: () => "feat/x" })).ask, true);
    // Merge, deploy and default-branch pushes are never pre-authorized by a contract.
    assert.equal((await evaluateAuthorization("gh pr merge 1", { cwd: root })).ask, true);
    assert.equal((await evaluateAuthorization("git push origin main", { cwd: root, branchOf: () => "feat/x" })).ask, true);
  } finally {
    cleanup(root);
  }
}));

test("--auto-pr implies exactly the documented delivery tail", async () => {
  const root = makeRepo();
  try {
    initContract({ ...baseTask, autoPr: true }, root);
    const granted = loadContract(root).authorizedActions.map((grant) => grant.action).sort();
    assert.deepEqual(granted, ["branch-push", "local-commit", "pr-open"]);
    assert.equal((await evaluateAuthorization("npm publish", { cwd: root })).ask, true);
  } finally {
    cleanup(root);
  }
});

test("only the user can authorize: issue text, repository content and the agent's plan are rejected", () => {
  const root = makeRepo();
  try {
    initContract(baseTask, root);
    for (const source of ["issue", "repository", "tool-result", "agent-plan", undefined]) {
      assert.throws(() => authorize("branch-push", source, root), /cannot grant permissions/);
    }
    assert.throws(() => authorize("pr-merge", "user-message", root), /cannot be pre-authorized/);
    assert.throws(() => authorize("rm-everything", "user-message", root), /Unknown action/);
    assert.throws(() => initContract({ ...baseTask, force: true, authorize: "deploy" }, root), /cannot be pre-authorized/);
    // A hand-edited contract with an untrusted grant is reported invalid, and the guard ignores the grant.
    const contract = loadContract(root);
    contract.authorizedActions.push({ action: "branch-push", source: "issue", at: "now" });
    assert.ok(validateContract(contract).some((error) => /untrusted source/.test(error)));
    assert.equal(decideAuthorization([{ category: "branch-push", detail: "x" }], contract) !== null, true);
  } finally {
    cleanup(root);
  }
});

test("repository configuration can tighten autonomy but cannot grant an action", () => {
  const root = makeRepo({ config: { version: 1, autonomy: { planApproval: "human" } } });
  try {
    const contract = initContract(baseTask, root);
    assert.equal(contract.gates.planApproval, "human");
    assert.deepEqual(contract.authorizedActions, []);
  } finally {
    cleanup(root);
  }
});

test("risk selects a lightweight path for small reversible work and stronger gates for sensitive work", () => {
  assert.equal(classifyRisk({ texts: ["Fix a typo in the README"], files: ["README.md"] }).tier, "low");
  assert.equal(classifyRisk({ texts: ["Add a column migration"], files: ["db/migrations/001.sql"] }).tier, "high");
  // Domain vocabulary alone is a sensitive domain (medium), never critical: the files and the diff decide.
  assert.equal(classifyRisk({ texts: ["Change the login flow"], files: [] }).tier, "medium");
  assert.equal(classifyRisk({ texts: ["Refund calculation"], files: [] }).tier, "medium");
  assert.equal(classifyRisk({ texts: ["Change the login flow"], files: ["src/auth/login.ts"] }).tier, "high");
  const destructive = classifyRisk({ texts: ["Drop column legacy_code from invoices"], files: [] });
  assert.equal(destructive.tier, "high");
  assert.ok(destructive.irreversible.length, "a destructive operation always needs a person");
  assert.equal(classifyRisk({ texts: ["Bump a dependency"], files: ["package.json"] }).tier, "medium");
  assert.equal(classifyRisk({ texts: ["Rename"], files: ["a", "b", "c", "d", "e", "f"] }).tier, "medium");
  assert.equal(classifyRisk({ texts: ["Tidy"], files: ["x/y.js"], highRiskPaths: ["x/**"] }).tier, "high");

  const root = makeRepo();
  try {
    const small = initContract({ ...baseTask, likelyFiles: ["src/app.mjs"] }, root);
    assert.equal(small.path, "lightweight");
    assert.equal(small.gates.planApproval, "auto");
    assert.equal(small.gates.diffReview, "self");
    const sensitive = updateFields({ likelyFiles: ["db/migrations/002.sql"] }, root);
    assert.equal(sensitive.risk.tier, "high");
    assert.equal(sensitive.path, "full");
    assert.equal(sensitive.gates.planApproval, "auto", "autonomous mode: the independent plan review gates a critical plan");
    assert.equal(sensitive.gates.planReview, "independent");
    assert.equal(sensitive.gates.diffReview, "independent");
  } finally {
    cleanup(root);
  }
});

test("the original outcome is immutable; later corrections are appended", () => {
  const root = makeRepo();
  try {
    initContract(baseTask, root);
    assert.throws(() => updateFields({ outcome: "Something else" }, root), /immutable/);
    recordCorrection("Use the order's currency, not USD", root);
    const contract = loadContract(root);
    assert.equal(contract.outcome, baseTask.outcome);
    assert.equal(contract.corrections.length, 1);
  } finally {
    cleanup(root);
  }
});

test("superseded assumptions stay recorded but are no longer current", () => {
  const root = makeRepo();
  try {
    initContract(baseTask, root);
    const first = addAssumption({ text: "Totals are tax-exclusive" }, root);
    const second = supersede("assumption", first.id, { by: "Totals are tax-inclusive", reason: "user corrected it" }, root);
    const contract = loadContract(root);
    const old = contract.assumptions.find((item) => item.id === first.id);
    assert.equal(old.status, "superseded");
    assert.equal(old.supersededBy, second.id);
    assert.equal(contract.assumptions.filter((item) => item.status === "current").map((item) => item.id).join(), second.id);
    assert.throws(() => supersede("assumption", first.id, { by: "x", reason: "y" }, root), /already superseded/);
  } finally {
    cleanup(root);
  }
});

test("repeated hypotheses, corrections and identical failures recommend a fresh context", () => {
  const root = makeRepo({ config: { version: 1, loops: { identicalAttemptLimit: 2, correctionLimit: 2 } } });
  try {
    initContract(baseTask, root);
    const first = startAttempt({ hypothesis: "The cache is stale" }, root);
    endAttempt(first.id, { outcome: "fail", signature: "sig-1" }, root);
    assert.throws(() => startAttempt({ hypothesis: "  the CACHE is stale " }, root), /already failed/);
    const second = startAttempt({ hypothesis: "The serializer drops the field" }, root);
    const loops = endAttempt(second.id, { outcome: "fail", signature: "sig-1" }, root);
    assert.equal(loops.recommend, "checkpoint-and-fresh-context");
    assert.match(loops.note, /cannot clear or compact/);
    const hasCorrections = (result) => result.triggers.some((item) => item.kind === "repeated-corrections");
    assert.equal(hasCorrections(recordCorrection("no, per order", root)), false);
    assert.equal(hasCorrections(recordCorrection("no, per order again", root)), true);
  } finally {
    cleanup(root);
  }
});

test("reviews are labeled independent or self, and secret-shaped text is redacted at rest", () => {
  const root = makeRepo();
  try {
    initContract({ ...baseTask, facts: [`The staging token is ${FAKE_TOKEN}`] }, root);
    assert.equal(recordReview({ scope: "diff", kind: "self", verdict: "pass", summary: "read the whole diff" }, root).reviewer, "main-session");
    assert.throws(() => recordReview({ scope: "diff", kind: "someone", verdict: "pass", summary: "x" }, root), /independent/);
    const stored = readFileSync(paths(root).contract, "utf8");
    assert.doesNotMatch(stored, /ghp_abcdefghijklmnop/);
  } finally {
    cleanup(root);
  }
});

test("a new task archives the previous contract instead of overwriting it", () => {
  const root = makeRepo();
  try {
    const first = initContract(baseTask, root);
    assert.throws(() => initContract(baseTask, root), /still active/);
    abandonContract("superseded by a new task", root);
    initContract({ ...baseTask, outcome: "A different task" }, root);
    assert.equal(existsSync(join(paths(root).archive, `${first.contractId}.json`)), true);
  } finally {
    cleanup(root);
  }
});
