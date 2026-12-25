// Does the test node's `run --required` reuse a check a builder registered and ran on the same head?
import { pathToFileURL } from "node:url";
const root = process.argv[2];
const load = (p) => import(pathToFileURL(`${root}/${p}`).href);
const R = await load("scripts/verification-registry.mjs");
const { initContract } = await load("scripts/task-contract.mjs");
const { cleanup, makeRepo, edit } = await load("tests/task-fixture.mjs");
const env = { ...process.env }; delete env.DELIVERYIQ_PERMISSION_MODE;
const repo = makeRepo({ value: "ok", extra: { "package.json": JSON.stringify({ name: "x", scripts: { test: "node check.mjs" } }), "focused.mjs": "console.log('focused ok');\n" } });
try {
  initContract({ outcome: "Change app", criteria: [{ id: "AC1", text: "ok", checks: ["test"] }], likelyFiles: ["src/app.mjs"] }, repo);
  edit(repo, "src/app.mjs", "export const app = 2;\n");
  R.registerCheck(repo, { id: "focused-app", command: "node focused.mjs", inputs: "src/**" });
  R.executeCheck(repo, "focused-app", { env });           // the builder's focused check
  const defs = R.checkDefinitions(repo);
  const required = R.requiredCheckIds(repo, null, defs);
  // What the test node's `run --required` would plan: CLI path uses planRequired (exported name differs by version).
  const plannerName = Object.keys(R).find((k) => /plan/i.test(k) && /required|run/i.test(k));
  const planned = plannerName ? R[plannerName](repo, { env }) : null;
  console.log(JSON.stringify({ requiredIds: required, focusedRequired: defs.get("focused-app")?.required, planner: plannerName, willRun: planned?.run, reused: planned?.reused?.map((r) => r.id) }));
  R.executeCheck(repo, "test", { env });                  // builder runs the required id itself
  const again = plannerName ? R[plannerName](repo, { env }) : null;
  console.log(JSON.stringify({ afterBuilderRanTest: { willRun: again?.run, reused: again?.reused?.map((r) => r.id) } }));
} finally { cleanup(repo); }
