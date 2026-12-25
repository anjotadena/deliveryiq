// Drives a full deliver graph through the graph-state CLI as separate processes, the way the model does.
// usage: node graph-run.mjs <plugin-root> <mode: legacy|step> <scenario: clean|three-fixes|review-twice>
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [root, mode, scenario] = process.argv.slice(2);
const script = join(root, "scripts", "graph-state.mjs");
const { NODE_CONTRACTS } = await import(pathToFileURL(script).href);
const cwd = mkdtempSync(join(tmpdir(), "reaudit-graph-"));
const env = { ...process.env };
delete env.DELIVERYIQ_PERMISSION_MODE;
let calls = 0, bytes = 0, ms = 0, maxOut = 0;
const log = [];
function cli(args) {
  const t = Date.now();
  const r = spawnSync(process.execPath, [script, ...args], { cwd, env, encoding: "utf8" });
  ms += Date.now() - t; calls += 1; bytes += r.stdout.length; maxOut = Math.max(maxOut, r.stdout.length);
  if (r.status !== 0) { const e = new Error((r.stderr || r.stdout).trim().split("\n").at(-1)); e.args = args; throw e; }
  return r.stdout;
}
const kinds = (n) => NODE_CONTRACTS[n].evidence;
function pass(n) {
  if (mode === "step") return cli(["step", n, ...kinds(n).flatMap((k) => ["--evidence", `${k}=${k} ok`])]);
  cli(["enter", n]);
  for (const k of kinds(n)) cli(["evidence", n, "--kind", k, "--summary", `${k} ok`, "--result", "pass"]);
  return cli(["complete", n, "pass"]);
}
function fail(n, sig) {
  if (mode === "step") return cli(["step", n, "--evidence", `${kinds(n)[0]}=${n} failed`, "--outcome", "fail-retryable", "--signature", sig]);
  cli(["enter", n]);
  cli(["evidence", n, "--kind", kinds(n)[0], "--summary", `${n} failed`, "--result", "fail"]);
  return cli(["complete", n, "fail-retryable", "--signature", sig]);
}
const build = ["implement", "test", "verify"];
let outcome = "completed";
try {
  cli(["init", "--goal", "re-audit run"]);
  for (const n of ["intake", "analyze", "challenge", "plan"]) pass(n);
  cli(["approve", "--by", "auditor", "--summary", "approved"]);
  for (const n of build) pass(n);
  if (scenario === "three-fixes") {
    fail("review", "review:F1");
    for (const n of [...build, "review", "submit-pr"]) pass(n);
    fail("monitor-pipeline", "ci:lint");
    for (const n of [...build, "review", "submit-pr", "monitor-pipeline"]) pass(n);
    fail("resolve-review-comments", "comment:rename");
    for (const n of [...build, "review", "submit-pr", "monitor-pipeline", "resolve-review-comments", "update-work-item"]) pass(n);
  } else if (scenario === "review-twice") {
    fail("review", "review:F1");
    for (const n of build) pass(n);
    fail("review", "review:F2");
    for (const n of build) pass(n);
    for (const n of ["review", "submit-pr", "monitor-pipeline", "resolve-review-comments", "update-work-item"]) pass(n);
  } else {
    for (const n of ["review", "submit-pr", "monitor-pipeline", "resolve-review-comments", "update-work-item"]) pass(n);
  }
} catch (e) {
  outcome = `blocked at ${e.args.slice(0, 2).join(" ")}: ${e.message.slice(0, 160)}`;
}
console.log(JSON.stringify({ root: root.split(/[\\/]/).slice(-3, -2)[0], mode, scenario, outcome, calls, stdoutBytes: bytes, maxCallBytes: maxOut, bytesPerCall: Math.round(bytes / calls), ms, msPerCall: Math.round(ms / calls) }));
