import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { verifyScaffold } from "../scripts/scaffold-repo.mjs";
import { DEFAULT_LIMITS, limitsFor } from "../scripts/lib/task-store.mjs";
import { validatePlugin } from "../scripts/validate-plugin.mjs";
import { cleanup, makeRepo } from "./task-fixture.mjs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function adapterErrors(adapter) {
  const root = mkdtempSync(join(tmpdir(), "deliveryiq-adapter-"));
  try {
    mkdirSync(join(root, ".claude"), { recursive: true });
    writeFileSync(join(root, ".claude", "deliveryiq.json"), JSON.stringify({ version: 1, ...adapter }));
    return verifyScaffold(root).errors;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("existing adapters stay valid and every new setting is optional", () => {
  assert.deepEqual(adapterErrors({}), []);
  assert.deepEqual(adapterErrors({ autoContinue: { enabled: true }, handoff: { track: false } }), []);
  assert.deepEqual(
    adapterErrors({
      verification: { maxRepairAttempts: 5, maxNoProgress: 2, maxRepeatedFailures: 3, checkTimeoutSeconds: 900, gateOnStop: true },
      exploration: { maxFiles: 60, maxSearches: 80 },
      loops: { identicalAttemptLimit: 3, correctionLimit: 3, driftLimit: 4 },
      checkpoint: { retainDays: 14, keep: 8 },
      autonomy: { planApproval: "human", highRiskPaths: ["src/billing/**"] },
    }),
    [],
  );
});

test("retry, timeout and loop settings are bounded: an unbounded value is rejected", () => {
  const errors = adapterErrors({ verification: { maxRepairAttempts: 1000, gateOnStop: "yes", unknown: 1 }, exploration: { maxFiles: 0 }, loops: { driftLimit: 1 }, checkpoint: { keep: 0 } });
  for (const expected of [/maxRepairAttempts must be an integer from 1 to 10/, /gateOnStop must be a boolean/, /verification has unsupported field unknown/, /exploration.maxFiles/, /loops.driftLimit/, /checkpoint.keep/]) {
    assert.ok(errors.some((error) => expected.test(error)), `expected ${expected} in ${errors.join(" | ")}`);
  }
});

test("repository configuration cannot grant authorization", () => {
  const errors = adapterErrors({ autonomy: { authorizedActions: ["branch-push"], planApproval: "sometimes" } });
  assert.ok(errors.some((error) => /authorization is never granted from repository configuration/.test(error)));
  assert.ok(errors.some((error) => /planApproval must be auto or human/.test(error)));
});

test("limits resolve defaults, then configuration, and ignore invalid values", () => {
  const plain = makeRepo();
  const tuned = makeRepo({ config: { version: 1, verification: { maxRepairAttempts: 7, gateOnStop: false }, autonomy: { planApproval: "human" } } });
  const invalid = makeRepo({ config: { version: 1, verification: { maxRepairAttempts: 9999 } } });
  try {
    assert.deepEqual(limitsFor(plain, {}), { ...DEFAULT_LIMITS });
    assert.equal(limitsFor(tuned, {}).maxRepairAttempts, 7);
    assert.equal(limitsFor(tuned, {}).gateOnStop, false);
    assert.equal(limitsFor(tuned, {}).planApproval, "human");
    assert.equal(limitsFor(invalid, {}).maxRepairAttempts, DEFAULT_LIMITS.maxRepairAttempts);
    assert.equal(limitsFor(plain, { DELIVERYIQ_NO_VERIFY_GATE: "1" }).gateOnStop, false);
  } finally {
    for (const root of [plain, tuned, invalid]) cleanup(root);
  }
});

test("the plugin still validates with the new hooks, scripts and references", () => {
  const result = validatePlugin(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
  assert.deepEqual(result.errors, []);
});
