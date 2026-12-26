#!/usr/bin/env node

// Delivery performance from the ledgers DeliveryIQ already writes; no new platform, no network.
//
//   delivery-metrics.mjs report [--json]
//
// Every number carries a label: measured (read from a ledger), estimated (arithmetic on measured numbers with a
// stated assumption) or unavailable (the ledger that would hold it does not exist). Token usage per session is
// reported by `batch-state.mjs metrics`, which reads the session transcripts.

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { stateDir } from "./lib/paths.mjs";
import { findRoot } from "./lib/task-store.mjs";
import { ownerRoot } from "./lib/workspace-marker.mjs";

function readLines(file) {
  if (!existsSync(file)) return null;
  const items = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      items.push(JSON.parse(line));
    } catch {
      // a torn line is skipped, never guessed
    }
  }
  return items;
}

const measured = (value, unit = null) => ({ value, ...(unit ? { unit } : {}), label: "measured" });
const estimated = (value, unit, assumption) => ({ value, unit, label: "estimated", assumption });
const unavailable = (why) => ({ value: null, label: "unavailable", why });
const minutes = (ms) => Math.round((ms / 60_000) * 10) / 10;
const time = (event) => Date.parse(event.at);

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

export function deliveryMetrics(root) {
  const directory = stateDir(root);
  const graph = readLines(join(directory, "events.jsonl"));
  const task = readLines(join(directory, "task-events.jsonl"));
  const batch = readLines(join(directory, "batch", "events.jsonl"));
  const hooks = readLines(join(directory, "hook-timing.jsonl"));
  const report = { root, measuredFrom: [] };

  if (graph?.length) {
    report.measuredFrom.push("events.jsonl");
    const start = time(graph[0]);
    const end = time(graph.at(-1));
    const nodes = {};
    const open = new Map();
    let entries = 0;
    for (const event of graph) {
      if (event.type === "node.entered") {
        entries += 1;
        // step records when the node's work began, which is before the call that entered it.
        const started = Date.parse(event.startedAt ?? "");
        open.set(event.node, Number.isFinite(started) && started <= time(event) ? started : time(event));
      } else if ((event.type === "node.completed" || event.type === "node.skipped") && open.has(event.node)) {
        nodes[event.node] = (nodes[event.node] ?? 0) + time(event) - open.get(event.node);
        open.delete(event.node);
      }
    }
    const humanWait = graph.filter((event) => event.type === "wait.human.end").reduce((sum, event) => sum + (event.waitedMs ?? 0), 0);
    const failures = graph.filter((event) => event.type === "node.completed" && event.outcome !== "pass").length;
    report.elapsed = measured(minutes(end - start), "minutes");
    report.humanApprovalWait = measured(minutes(humanWait), "minutes");
    report.active = estimated(minutes(end - start - humanWait), "minutes", "elapsed minus recorded human-approval waits; idle time without a ledger event is not detectable");
    report.nodeMinutes = measured(Object.fromEntries(Object.entries(nodes).map(([node, ms]) => [node, minutes(ms)])), "minutes");
    report.nodeEntries = measured(entries);
    report.backEdges = measured(failures);
    report.resets = measured(graph.filter((event) => event.type === "workflow.resumed" && event.resetAttempts).length);
  } else {
    report.elapsed = unavailable("no delivery graph ledger");
  }

  if (task?.length) {
    report.measuredFrom.push("task-events.jsonl");
    const checks = task.filter((event) => event.type === "check.completed" || event.type === "job.killed");
    const verifyRuns = checks.filter((event) => event.phase === "verify");
    const byCheck = {};
    for (const event of verifyRuns) byCheck[event.check] = (byCheck[event.check] ?? 0) + 1;
    report.checkMinutes = measured(minutes(checks.reduce((sum, event) => sum + (event.durationMs ?? 0), 0)), "minutes");
    report.checkRuns = measured(verifyRuns.length);
    report.checkRunsById = measured(byCheck);
    report.checksReused = measured(task.filter((event) => event.type === "check.reused").reduce((sum, event) => sum + (event.checks?.length ?? 0), 0));
    report.killedJobs = measured(task.filter((event) => event.type === "job.killed").length);
    report.heavyLockWait = measured(minutes(checks.reduce((sum, event) => sum + (event.lockWaitMs ?? 0), 0)), "minutes");
    const reviews = task.filter((event) => event.type === "review.recorded" && event.scope === "diff");
    report.reviewRounds = measured(reviews.length);
    report.reviewsWithBlockingFindings = measured(reviews.filter((event) => event.verdict === "fail").length);
    report.stopGateBlocks = measured(task.filter((event) => ["gate.blocked", "gate.timeout"].includes(event.type)).length);
    report.riskUpgrades = measured(task.filter((event) => event.type === "risk.reassessed" && event.upgraded).length);
    const completed = task.filter((event) => event.type === "contract.completed").length;
    const blocked = task.filter((event) => ["contract.blocked", "gate.exhausted"].includes(event.type)).length;
    report.autonomousCompletion = completed + blocked ? estimated(Math.round((completed / (completed + blocked)) * 100), "percent", "delivered contracts over delivered plus blocked contracts in this ledger") : unavailable("no contract reached an end state");
  } else {
    report.checkMinutes = unavailable("no task ledger");
  }

  if (batch?.length) {
    report.measuredFrom.push("batch/events.jsonl");
    const finished = batch.filter((event) => event.type === "task.finished");
    report.batchTaskAttempts = measured(finished.length);
    report.batchTaskFailures = measured(finished.filter((event) => event.outcome !== "completed").length);
    report.batchRetries = measured(batch.filter((event) => event.type === "task.reopened").length);
    report.pullRequests = measured(batch.filter((event) => event.type === "batch.delivered").length);
  }

  if (hooks?.length) {
    report.measuredFrom.push("hook-timing.jsonl");
    const byHook = {};
    for (const entry of hooks) (byHook[`${entry.hook}:${entry.event ?? ""}`] ??= []).push(entry.ms);
    report.hookTiming = measured(Object.fromEntries(Object.entries(byHook).map(([hook, values]) => [hook, { calls: values.length, p50Ms: percentile(values, 50), p95Ms: percentile(values, 95), maxMs: Math.max(...values) }])));
  } else {
    report.hookTiming = unavailable("set DELIVERYIQ_HOOK_TIMING=1 to record hook durations");
  }
  report.tokens = unavailable("run batch-state.mjs metrics for per-session token usage read from transcripts");
  return report;
}

export function runCli(argv = process.argv.slice(2), cwd = process.cwd()) {
  const [command, ...rest] = argv;
  if (command !== "report") {
    console.error("Usage: delivery-metrics.mjs report [--json]");
    return 2;
  }
  const report = deliveryMetrics(ownerRoot(findRoot(cwd)));
  if (rest.includes("--json")) {
    console.log(JSON.stringify(report, null, 2));
    return 0;
  }
  for (const [key, entry] of Object.entries(report)) {
    if (!entry || typeof entry !== "object" || !("label" in entry)) continue;
    const value = entry.value === null ? `— (${entry.why})` : typeof entry.value === "object" ? JSON.stringify(entry.value) : `${entry.value}${entry.unit ? ` ${entry.unit}` : ""}`;
    console.log(`${key}: ${value} [${entry.label}${entry.assumption ? `: ${entry.assumption}` : ""}]`);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = runCli();
  } catch (error) {
    console.error(`DeliveryIQ metrics error: ${error.message}`);
    process.exitCode = 1;
  }
}
