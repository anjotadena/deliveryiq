// Loops back to implement from different nodes until implement's lifetime limit trips, then tries to recover.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const root = process.argv[2];
const G = await import(pathToFileURL(`${root}/scripts/graph-state.mjs`).href);
const cwd = mkdtempSync(join(tmpdir(), "reaudit-life-"));
const pass = (n) => { G.enterNode(n, cwd); for (const k of G.NODE_CONTRACTS[n].evidence) G.addEvidence(n, { kind: k, summary: "ok", result: "pass" }, cwd); G.completeNode(n, "pass", {}, cwd); };
let sig = 0;
const fail = (n) => { G.enterNode(n, cwd); G.addEvidence(n, { kind: G.NODE_CONTRACTS[n].evidence[0], summary: "fail", result: "fail" }, cwd); G.completeNode(n, "fail-retryable", { signature: `${n}:${++sig}` }, cwd); };
const log = [];
const step = (label, fn) => { try { fn(); log.push(`ok    ${label}`); return true; } catch (e) { log.push(`THROW ${label}: ${e.message.slice(0, 170)}`); return false; } };
G.initialize({ goal: "lifetime", cwd });
for (const n of ["intake", "analyze", "challenge", "plan"]) pass(n);
G.approve({ by: "auditor", summary: "ok" }, cwd);
// Each failure below comes from a node with budget left, so only implement's lifetime count grows.
const plan = ["test", "test", "verify", "review", "monitor-pipeline", "monitor-pipeline", "resolve-review-comments", "resolve-review-comments", "test"];
const upTo = { test: [], verify: ["test"], review: ["test", "verify"], "monitor-pipeline": ["test", "verify", "review", "submit-pr"], "resolve-review-comments": ["test", "verify", "review", "submit-pr", "monitor-pipeline"] };
let alive = true;
for (const failing of plan) {
  if (!(alive = step(`implement entry, then ${failing} fails`, () => { pass("implement"); for (const n of upTo[failing]) pass(n); fail(failing); }))) break;
}
if (alive) step("implement entry after the loops", () => pass("implement"));
const rec = G.loadState(cwd).nodes.implement;
log.push(`implement: attempts ${rec.attempts}/${rec.maxAttempts}, lifetime ${rec.lifetimeAttempts}, state ${G.loadState(cwd).status}`);
step("resume --reset-attempts implement", () => G.resume(cwd, { resetAttempts: "implement", reason: "new approach" }));
step("plain resume", () => G.resume(cwd));
step("enter implement after resume", () => G.enterNode("implement", cwd));
console.log(log.join("\n"));
