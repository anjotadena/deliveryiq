// A failed independent review followed by a self "pass" on the same, unchanged code.
import { pathToFileURL } from "node:url";
const root = process.argv[2];
const load = (p) => import(pathToFileURL(`${root}/${p}`).href);
const { initContract, recordReview, completeContract } = await load("scripts/task-contract.mjs");
const { registerCheck, executeCheck } = await load("scripts/verification-registry.mjs");
const { cleanup, makeRepo, edit } = await load("tests/task-fixture.mjs");
const env = { ...process.env }; delete env.DELIVERYIQ_PERMISSION_MODE;
const repo = makeRepo({ value: "ok" });
try {
  registerCheck(repo, { id: "unit", command: "node check.mjs" });
  initContract({ outcome: "Rework login", criteria: [{ id: "AC1", text: "ok", checks: ["unit"] }], likelyFiles: ["value.txt", "src/auth/login.mjs"] }, repo);
  edit(repo, "src/app.mjs", "export const app = 2;\n");
  executeCheck(repo, "unit", { env });
  const ind = recordReview({ scope: "diff", kind: "independent", verdict: "fail", summary: "off-by-one", blocking: 1 }, repo);
  const self = recordReview({ scope: "diff", kind: "self", verdict: "pass", summary: "no change made", blocking: 0 }, repo);
  let done; try { done = completeContract(repo, { env }).status; } catch (e) { done = `refused: ${e.message.slice(0, 120)}`; }
  console.log(JSON.stringify({ version: root.split(/[\\/]/).slice(-3, -2)[0], diffReviewGate: "independent", independentVerdict: ind.verdict, sameFingerprint: ind.fingerprint === self.fingerprint, selfLocalizedFix: self.localizedFix, fixFiles: self.fixFiles, completion: done }));
} finally { cleanup(repo); }
