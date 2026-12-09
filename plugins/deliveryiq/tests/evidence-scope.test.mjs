import test from "node:test";
import assert from "node:assert/strict";

import { evaluateGate, executeCheck } from "../scripts/verification-registry.mjs";
import { validateBlueprint } from "../scripts/scaffold-repo.mjs";
import { cleanup, edit, env, git, makeRepo } from "./task-fixture.mjs";

function gateConfig(inputs) {
  return { version: 1, qualityGates: { required: [{ id: "unit", command: "node check.mjs", source: "check.mjs", ...(inputs ? { inputs } : {}) }] } };
}

const fresh = (root) => evaluateGate(root, { env }).checks.find((check) => check.id === "unit");

test("without declared inputs any change invalidates evidence (the safe default is unchanged)", () => {
  const root = makeRepo({ value: "ok", config: gateConfig(null) });
  try {
    assert.equal(executeCheck(root, "unit", { env }).status, "passed");
    assert.equal(fresh(root).fresh, true);
    edit(root, "docs/notes.md", "unrelated\n");
    assert.equal(fresh(root).fresh, false);
  } finally {
    cleanup(root);
  }
});

test("declared inputs keep evidence valid across unrelated edits, and any relevant change invalidates it", () => {
  const root = makeRepo({ value: "ok", config: gateConfig(["value.txt", "check.mjs", "src/**"]) });
  try {
    const run = executeCheck(root, "unit", { env });
    assert.equal(run.status, "passed");
    assert.ok(run.revision.scoped);

    edit(root, "docs/notes.md", "unrelated documentation change\n");
    let entry = fresh(root);
    assert.equal(entry.fresh, true);
    assert.equal(entry.freshBy, "declared-inputs");
    assert.equal(evaluateGate(root, { env }).verdict, "pass");

    edit(root, "src/app.mjs", "export const app = 2;\n");
    assert.equal(fresh(root).fresh, false, "a declared input changed");
    executeCheck(root, "unit", { env });
    assert.equal(fresh(root).fresh, true);

    edit(root, "package.json", '{"name":"x","dependencies":{"left-pad":"1.0.0"}}\n');
    assert.equal(fresh(root).fresh, false, "dependency manifests always invalidate, whatever inputs a check declares");
    executeCheck(root, "unit", { env });

    edit(root, "value.txt", "bad");
    assert.equal(fresh(root).fresh, false);
  } finally {
    cleanup(root);
  }
});

test("a failed run is never reused as success, and changing the declared inputs changes the evidence identity", () => {
  const root = makeRepo({ value: "bad", config: gateConfig(["value.txt", "check.mjs"]) });
  try {
    assert.equal(executeCheck(root, "unit", { env }).status, "failed");
    assert.equal(evaluateGate(root, { env }).verdict, "fail");
    edit(root, "value.txt", "ok");
    executeCheck(root, "unit", { env });
    assert.equal(fresh(root).status, "passed");
    // Re-declaring the inputs (even to a superset) must not let the previous run vouch for them.
    edit(root, ".claude/deliveryiq.json", `${JSON.stringify(gateConfig(["value.txt", "check.mjs", "other/**"]), null, 2)}\n`);
    git(root, "add", "-A");
    assert.equal(fresh(root).fresh, false);
  } finally {
    cleanup(root);
  }
});

test("the adapter validator accepts well-formed inputs and rejects absolute, parent-escaping or oversized ones", () => {
  const base = (inputs) => ({ version: 1, qualityGates: { required: [{ id: "unit", command: "node check.mjs", source: "check.mjs", inputs }] } });
  const check = (inputs) => validateBlueprint({ schemaVersion: 1, pluginVersion: "0.7.0", summary: "s", artifacts: [{ path: ".claude/deliveryiq.json", kind: "adapter", operation: "create", rationale: "r", evidence: ["check.mjs"], content: JSON.stringify(base(inputs)) }] }, makeRootWithCheck()).errors.filter((error) => /inputs/.test(error));
  assert.deepEqual(check(["src/**", "tests/**"]), []);
  assert.equal(check(["../secrets/**"]).length, 1);
  assert.equal(check(["/etc/passwd"]).length, 1);
  assert.equal(check(Array.from({ length: 21 }, (_, index) => `d${index}/**`)).length, 1);
});

function makeRootWithCheck() {
  return makeRepo({ value: "ok" });
}
