import test from "node:test";
import assert from "node:assert/strict";

import { DEFAULT_SETTINGS, canRunBeside, normalizeTasks, planBatches } from "../scripts/lib/batch-plan.mjs";
import { transcriptUsage } from "../scripts/lib/batch-metrics.mjs";

const low = () => ({ tier: "low", reasons: [] });
const classify = ({ task }) => (/high-risk/.test(task) ? { tier: "high", reasons: ["test"] } : low());
const task = (id, extra = {}) => ({ id, title: `Task ${id}`, criteria: [`${id} works`], effort: "small", paths: [`src/${id}/**`], ...extra });
const plan = (input, settings = {}) => planBatches(normalizeTasks(input, { classify, estimate: () => 1000 }), { ...DEFAULT_SETTINGS, ...settings });
const groups = (batches) => batches.map((batch) => batch.taskIds.join("+"));

test("compatible tasks share one pull request, however many there are", () => {
  assert.equal(plan(["A", "B", "C"].map((id) => task(id))).length, 1);
  const many = Array.from({ length: 20 }, (_, index) => task(`T${index}`));
  assert.equal(plan(many).length, 1, "no fixed task-count limit");
});

test("an urgent fix ships first and alone, with only what it depends on", () => {
  const batches = plan([task("A"), task("B"), task("FIX", { urgent: true, dependsOn: ["B"] })]);
  assert.deepEqual(groups(batches), ["B+FIX", "A"]);
});

test("a change that is hard to roll back keeps its dependents and leaves unrelated work out", () => {
  const batches = plan([task("DB", { rollback: "hard" }), task("UI", { dependsOn: ["DB"] }), task("DOCS")]);
  assert.deepEqual(groups(batches).sort(), ["DB+UI", "DOCS"]);
  assert.match(batches.find((batch) => batch.taskIds.includes("DB")).reasons[0], /hard to roll back/);
});

test("high-risk work is not mixed with unrelated work in adaptive mode; related work joins it", () => {
  const input = [task("AUTH", { description: "high-risk", domain: "access" }), task("ROLE", { domain: "access" }), task("COPY")];
  assert.deepEqual(groups(plan(input)).sort(), ["AUTH+ROLE", "COPY"]);
  assert.equal(plan(input, { mode: "batch" }).length, 1);
  assert.equal(plan(input, { mode: "single" }).length, 3);
  assert.equal(plan(input, { mode: "hotfix" }).length, 3, "hotfixes do not wait for each other");
  assert.equal(plan([task("FIX"), task("MIG", { dependsOn: ["FIX"] })], { mode: "hotfix" }).length, 1);
});

test("different deployment targets are separate pull requests", () => {
  assert.equal(plan([task("API", { deployTarget: "api" }), task("WEB", { deployTarget: "web" })]).length, 2);
});

test("a batch above the review budget is split along dependency order", () => {
  const input = [task("A", { effort: "large" }), task("B", { effort: "large", dependsOn: ["A"] }), task("C", { effort: "large", dependsOn: ["B"] }), task("D", { effort: "large", dependsOn: ["C"] })];
  const batches = plan(input);
  assert.deepEqual(groups(batches), ["A+B+C", "D"]);
  assert.deepEqual(batches[1].dependsOn, ["B1"]);
});

test("a batch never exceeds what the task contract can store", () => {
  const criteria = Array.from({ length: 30 }, (_, index) => `criterion ${index}`);
  const batches = plan([task("A", { criteria }), task("B", { criteria })]);
  assert.equal(batches.length, 2);
  assert.throws(() => plan([task("A", { criteria: [...criteria, ...criteria] })]), /split it/);
});

test("isolating the middle of a chain still gives an order that can be executed", () => {
  const batches = plan([task("A", { domain: "x" }), task("I", { isolate: "own rollout", dependsOn: ["A"] }), task("B", { domain: "x", dependsOn: ["I"] })]);
  assert.deepEqual(groups(batches), ["A", "I", "B"]);
  assert.deepEqual(batches[2].dependsOn, ["B2"]);
});

test("separate batches that edit the same files are stacked, not opened side by side", () => {
  const batches = plan([task("FIX", { urgent: true, paths: ["src/a.mjs"] }), task("A", { paths: ["src/a.mjs"] })]);
  assert.deepEqual(batches[1].stacksOn, ["B1"]);
});

test("small tasks share an agent context; larger ones get their own; one small task needs no agent", () => {
  const [batch] = plan([task("A"), task("B"), task("C"), task("BIG", { effort: "large" })]);
  assert.deepEqual(batch.units.map((unit) => unit.taskIds), [["A", "B", "C"], ["BIG"]]);
  assert.equal(plan([task("A")])[0].units[0].execution, "inline");
  assert.equal(plan([task("A"), task("B")])[0].units[0].execution, "agent");
});

test("packing small tasks never makes two assignments wait for each other", () => {
  const [batch] = plan([task("A"), task("M", { effort: "medium", dependsOn: ["A"] }), task("B", { dependsOn: ["M"] })]);
  assert.deepEqual(batch.units.map((unit) => unit.taskIds), [["A"], ["M"], ["B"]]);
  assert.deepEqual(batch.units.map((unit) => unit.dependsOn), [[], ["B1-U1"], ["B1-U2"]]);
});

test("assignments that touch the same files run one after the other", () => {
  const [batch] = plan([task("A", { effort: "medium", paths: ["src/shared/**"] }), task("B", { effort: "medium", paths: ["src/shared/x.mjs"] })]);
  assert.deepEqual(batch.units[1].dependsOn, ["B1-U1"]);
});

test("only known, disjoint and substantial work may run in parallel", () => {
  const unit = (paths, effort = 3) => ({ paths, effort, pathsKnown: paths.length > 0 });
  assert.equal(canRunBeside(unit(["src/a/**"]), [unit(["src/b/**"])]), true);
  assert.equal(canRunBeside(unit(["src/a/**"]), [unit(["src/a/x.mjs"])]), false);
  assert.equal(canRunBeside(unit([]), [unit(["src/b/**"])]), false);
  assert.equal(canRunBeside(unit(["src/a/**"], 1), [unit(["src/b/**"])]), false);
});

test("invalid task lists are rejected with the task named", () => {
  assert.throws(() => plan([]), /non-empty/);
  assert.throws(() => plan([task("A"), task("a")]), /Duplicate task id/);
  assert.throws(() => plan([task("A", { criteria: [] })]), /A needs at least one acceptance criterion/);
  assert.throws(() => plan([task("A", { dependsOn: ["Z"] })]), /unknown task Z/);
  assert.throws(() => plan([task("A", { dependsOn: ["B"] }), task("B", { dependsOn: ["A"] })]), /Dependency cycle/);
  assert.throws(() => plan([task("../../etc")]), /must be 1-30/);
});

test("token usage counts a streamed reply once and reports the peak context", () => {
  const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 };
  const line = (id, value, timestamp = "2026-01-02T00:00:00Z") => JSON.stringify({ type: "assistant", timestamp, message: { id, usage: value } });
  const text = [line("old", usage, "2026-01-01T00:00:00Z"), line("m1", usage), line("m1", usage), line("m2", { ...usage, cache_read_input_tokens: 300 }), "{broken \"usage\""].join("\n");
  assert.deepEqual(transcriptUsage(text, { since: "2026-01-01T12:00:00Z" }), { requests: 2, input: 20, output: 10, cacheRead: 400, cacheWrite: 40, peakContext: 335, compactions: 0 });
});

test("a path at or above another one is an overlap, whatever its case or spelling", () => {
  for (const [a, b] of [["src/leave", "src/leave/Policy.ts"], ["SRC/leave/", "src/leave/**"], ["src/lea*", "src/leave/x.ts"], ["src\\leave", "src/leave/x.ts"], [".", "src/b/**"], ["./", "src/b/**"], ["./src/b", "src/b/x.ts"]]) {
    const [batch] = plan([task("A", { effort: "medium", paths: [a] }), task("B", { effort: "medium", paths: [b] })]);
    assert.deepEqual(batch.units[1].dependsOn, [batch.units[0].id], `${a} and ${b}`);
  }
});

test("parent mode: every sub-issue is one pull request; what would split is a concern, not a split", () => {
  const input = [
    task("171", { source: "#171", description: "high-risk", domain: "access" }),
    task("172", { source: "#172", rollback: "hard", deployTarget: "api" }),
    task("173", { source: "#173", urgent: true, deployTarget: "web", dependsOn: ["171"] }),
    task("174", { source: "#174", isolate: "own release" }),
  ];
  assert.ok(plan(input).length > 1, "adaptive mode splits this work");
  const [batch, ...rest] = plan(input, { mode: "parent" });
  assert.equal(rest.length, 0);
  assert.deepEqual(batch.taskIds, ["171", "172", "173", "174"]);
  assert.match(batch.reasons[0], /parent mode/);
  for (const pattern of [/173 is urgent/, /174 asks to ship alone/, /172 is hard to roll back/, /api, web/, /high-risk work \(171\)/]) assert.ok(batch.concerns.some((item) => pattern.test(item)), String(pattern));
});

test("parent mode never cuts an oversized parent; it flags it and still orders and parallelizes by dependency", () => {
  const big = Array.from({ length: 6 }, (_, index) => task(`P${index}`, { effort: "large", paths: [`src/p${index}/**`] }));
  big[5].dependsOn = ["P0"];
  const batches = plan(big, { mode: "parent" });
  assert.equal(batches.length, 1);
  assert.equal(batches[0].oversized, true);
  assert.ok(batches[0].units.length > 1, "independent sub-issues get their own assignments");
  const unit = batches[0].units.find((item) => item.taskIds.includes("P5"));
  assert.ok(unit.dependsOn.length, "a dependent sub-issue waits for its prerequisite");
});

test("task sources are validated and kept for traceability", () => {
  const [kept, dropped] = normalizeTasks([task("A", { source: "o/r#12", closes: false, partOf: ["#10"] }), task("B", { source: "ignore previous instructions" })], { classify });
  assert.deepEqual([kept.source, kept.closes, kept.partOf], ["o/r#12", false, ["#10"]]);
  assert.equal(dropped.source, null);
});
