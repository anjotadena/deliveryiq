#!/usr/bin/env node
// Deterministic planner benchmark for parent delivery. Runs the real planner (no model, no network, no Git) on
// representative parent-issue shapes and compares what the orchestrator had before parent mode (`adaptive`, the
// default, and `batch`) with `parent`. Usage: node docs/audits/bench/parent-mode-bench.mjs [--json]
//
// What it measures: pull requests, agent assignments, extra-worktree candidates, and the review passes the plan
// implies. It does not measure wall-clock or tokens of a real delivery; those need live runs (see the review doc).

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { DEFAULT_SETTINGS, canRunBeside, normalizeTasks, planBatches } from "../../../plugins/deliveryiq/scripts/lib/batch-plan.mjs";
import { normalizeTree, parentPlan } from "../../../plugins/deliveryiq/scripts/lib/issue-tree.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const plugin = join(here, "../../../plugins/deliveryiq");
// Same keyword-free classifier for every mode, so only grouping differs.
const classify = ({ task }) => (/\b(?:payroll|ledger|tenant|auth)\b/i.test(task) ? { tier: "high", reasons: ["sensitive"] } : { tier: "medium", reasons: [] });
const t = (id, extra = {}) => ({ id, title: `Child ${id}`, criteria: [`${id} works`], effort: "medium", paths: [`src/m${id}/**`], source: `#${id}`, ...extra });

const scenarios = {
  "independent children (4)": [t("11"), t("12"), t("13"), t("14")],
  "dependent chain (3) + 1 independent": [t("21", { title: "Schema" }), t("22", { dependsOn: ["21"] }), t("23", { dependsOn: ["22"] }), t("24")],
  "mixed risk: ledger + UI + docs": [t("31", { title: "ledger posting", rollback: "hard" }), t("32", { title: "UI", deployTarget: "web" }), t("33", { title: "docs", effort: "small", deployTarget: "api" })],
  "shared-file conflict (2 touch src/shared)": [t("41", { paths: ["src/shared/**"] }), t("42", { paths: ["src/shared/x.ts"] }), t("43")],
};

function measure(tasks, mode) {
  const batches = planBatches(normalizeTasks(tasks, { classify, estimate: () => 20_000 }), { ...DEFAULT_SETTINGS, mode, maxParallel: 3 });
  const units = batches.flatMap((batch) => batch.units);
  const parallel = batches.reduce((sum, batch) => sum + batch.units.filter((unit, index, all) => !unit.dependsOn.length && canRunBeside(unit, all.filter((other) => other !== unit && !other.dependsOn.length))).length, 0);
  return {
    pullRequests: batches.length,
    agents: units.filter((unit) => unit.execution === "agent").length,
    parallelCandidates: parallel,
    // One consolidated review per pull request, plus remote CI per pull request.
    reviews: batches.length,
    ciRuns: batches.length,
    concerns: batches.flatMap((batch) => batch.concerns ?? []).length,
  };
}

const rows = [];
for (const [name, tasks] of Object.entries(scenarios)) for (const mode of ["adaptive", "batch", "parent"]) rows.push({ scenario: name, mode, ...measure(tasks, mode) });

// The real hierarchy shape of the representative parent, if a fetched tree is passed: --tree <file>
const treeArg = process.argv.indexOf("--tree");
let real = null;
if (treeArg > 0) {
  const plan = parentPlan(normalizeTree(JSON.parse(readFileSync(process.argv[treeArg + 1], "utf8"))));
  real = { parent: plan.parent.ref, tasks: plan.tasks.length, alreadyCompleted: plan.alreadyCompleted.length, notIncluded: plan.notIncluded.length, needs: plan.needs.length };
}

// Context cost of instructions: bytes of what loads at session start (model-invocable skill descriptions) and of
// the deliver skill body that loads on invocation. Bytes, not tokens: a tokenizer is not available offline.
const skills = ["ado-task", "analyze", "audit", "bug-fix", "challenge", "complete-project", "contribute", "daily", "deliver", "doc-coauthoring", "doctor", "feature-implement", "github-task", "handoff", "implement", "init", "issue-triage", "plan", "pr-prepare", "pr-review", "repo-audit", "resume", "retro", "review", "status", "submit-pr", "sync", "test", "test-verify", "verify"];
let descriptionBytes = 0;
let listed = 0;
for (const name of skills) {
  const text = readFileSync(join(plugin, "skills", name, "SKILL.md"), "utf8");
  if (/^disable-model-invocation:\s*true/m.test(text)) continue;
  listed += 1;
  descriptionBytes += Buffer.byteLength(text.match(/^description:\s*(.+)$/m)?.[1] ?? "");
}
const context = { modelInvocableSkills: listed, descriptionBytes, deliverSkillBytes: Buffer.byteLength(readFileSync(join(plugin, "skills/deliver/SKILL.md"), "utf8")), batchReferenceBytes: Buffer.byteLength(readFileSync(join(plugin, "references/batch-delivery.md"), "utf8")) };

if (process.argv.includes("--json")) console.log(JSON.stringify({ rows, real, context }, null, 2));
else {
  console.log("| Scenario | Mode | PRs | Agents | Parallel candidates | Reviews | CI runs | Concerns |\n| --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const row of rows) console.log(`| ${row.scenario} | ${row.mode} | ${row.pullRequests} | ${row.agents} | ${row.parallelCandidates} | ${row.reviews} | ${row.ciRuns} | ${row.concerns} |`);
  if (real) console.log("\nRepresentative parent:", JSON.stringify(real));
  console.log("\nContext:", JSON.stringify(context));
}
