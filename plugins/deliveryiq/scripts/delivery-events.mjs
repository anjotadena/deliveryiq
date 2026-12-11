#!/usr/bin/env node

// Event-driven progress for a delivery: instead of a recurring prompt that wakes the model every few minutes
// (most often to find nothing changed), run `wait` in the background. It blocks without using the model and
// returns only when something meaningful happened, so a model turn is spent only on news.
//
//   delivery-events.mjs since [--cursor <name>]                    print new meaningful events, or nothing
//   delivery-events.mjs wait  [--cursor <name>] [--timeout <s>] [--interval <s>]
//
// Meaningful: task started, implementation completed, a required check completed or was killed, a blocking
// failure, a human wait starting, a batch task finished, a pull request delivered or landed, delivery completed.
// Reads the existing ledgers only (graph events.jsonl, task-events.jsonl, batch/events.jsonl); writes only its
// cursor. Zero dependencies, no network.

import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { stateDir } from "./lib/paths.mjs";
import { ownerRoot } from "./lib/workspace-marker.mjs";
import { findRoot } from "./lib/task-store.mjs";

const LEDGERS = { graph: "events.jsonl", task: "task-events.jsonl", batch: join("batch", "events.jsonl") };

/** A one-line description of an event worth a model turn, or null. */
export function describe(source, event) {
  const type = event?.type;
  if (source === "graph") {
    if (type === "workflow.initialized") return `task started: ${String(event.goal ?? "").slice(0, 120)}`;
    if (type === "node.completed" && event.outcome === "pass" && event.node === "implement") return "implementation completed";
    if (type === "node.completed" && event.outcome === "pass" && event.node === "submit-pr") return "pull request submitted";
    if (type === "node.completed" && event.outcome === "pass" && event.currentNode === "done") return "delivery workflow completed";
    if (type === "node.completed" && event.outcome !== "pass") return `blocking failure: ${event.node} ${event.outcome} (now at ${event.currentNode})`;
    if (type === "node.stable-failure") return `blocking failure: ${event.node} failed twice with the same signature`;
    if (type === "node.budget-exhausted") return `blocking failure: ${event.node} exhausted its attempts`;
    if (type === "wait.human.start") return `waiting for a person: ${event.reason ?? event.node}`;
    return null;
  }
  if (source === "task") {
    if (type === "check.completed" && event.phase === "verify") return `check ${event.check} ${event.status} (${Math.round((event.durationMs ?? 0) / 1000)}s)`;
    if (type === "job.killed") return `check ${event.check} was killed (possibly out of memory)`;
    if (type === "gate.exhausted" || type === "contract.blocked") return `blocking failure: task blocked${event.reason ? ` (${String(event.reason).slice(0, 160)})` : ""}`;
    if (type === "contract.completed") return `task delivered (verdict ${event.verdict})`;
    if (type === "risk.reassessed" && event.upgraded) return `risk upgraded from ${event.before} to ${event.tier}`;
    return null;
  }
  if (type === "plan.created") return `delivery plan created: ${event.tasks} task(s) in ${event.batches} pull request(s)`;
  if (type === "batch.started") return `batch ${event.batch} started`;
  if (type === "task.finished") return `task ${event.task} ${event.outcome}${event.category ? ` (${event.category})` : ""}`;
  if (type === "batch.delivered") return `pull request delivered for ${event.batch}: ${event.pr}`;
  if (type === "batch.landed") return `batch ${event.batch} landed`;
  return null;
}

function cursorFile(root, name) {
  return join(stateDir(root), `.events-cursor-${String(name).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40) || "default"}.json`);
}

function readFrom(file, offset) {
  const size = statSync(file).size;
  if (size < offset) offset = 0; // the ledger was recreated (a new workflow): read it from the start
  if (size === offset) return { text: "", end: size };
  const length = Math.min(size - offset, 4 * 1024 * 1024);
  const buffer = Buffer.alloc(length);
  const handle = openSync(file, "r");
  try {
    readSync(handle, buffer, 0, length, offset);
  } finally {
    closeSync(handle);
  }
  const text = buffer.toString("utf8");
  const complete = text.lastIndexOf("\n") + 1; // a half-written last line is read next time
  return { text: text.slice(0, complete), end: offset + Buffer.byteLength(text.slice(0, complete)) };
}

/** New meaningful events since the cursor; advances the cursor. */
export function since(root, { cursor = "default" } = {}) {
  const directory = stateDir(root);
  const file = cursorFile(root, cursor);
  let offsets = {};
  try {
    offsets = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    offsets = {};
  }
  const events = [];
  const next = { ...offsets };
  for (const [source, relative] of Object.entries(LEDGERS)) {
    const path = join(directory, relative);
    if (!existsSync(path)) continue;
    const { text, end } = readFrom(path, offsets[source] ?? 0);
    next[source] = end;
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      const summary = describe(source, event);
      if (summary) events.push({ at: event.at ?? null, source, type: event.type, summary });
    }
  }
  mkdirSync(directory, { recursive: true });
  writeFileSync(file, `${JSON.stringify(next)}\n`, { mode: 0o600 });
  return events.sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

// Whether anything is still running that could produce an event; with nothing open, waiting is pointless.
export function somethingOpen(root) {
  const read = (path) => {
    try {
      return JSON.parse(readFileSync(path, "utf8"));
    } catch {
      return null;
    }
  };
  const directory = stateDir(root);
  const graph = read(join(directory, "state.json"));
  const contract = read(join(directory, "contract.json"));
  const batch = read(join(directory, "batch", "state.json"));
  return graph?.status === "active" || contract?.status === "active" || batch?.status === "active" || existsSync(join(directory, "verification", "running.json"));
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function wait(root, { cursor = "default", timeoutSeconds = 3600, intervalSeconds = 5 } = {}) {
  const deadline = Date.now() + timeoutSeconds * 1000;
  for (;;) {
    const events = since(root, { cursor });
    if (events.length) return { status: "events", events };
    if (!somethingOpen(root)) return { status: "idle", events: [], note: "no active delivery, verification run or batch: nothing to wait for" };
    if (Date.now() >= deadline) return { status: "timeout", events: [], note: `no meaningful event in ${timeoutSeconds}s` };
    sleep(Math.min(intervalSeconds * 1000, Math.max(100, deadline - Date.now())));
  }
}

function parse(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index].startsWith("--")) options[argv[index].slice(2)] = argv[index + 1] && !argv[index + 1].startsWith("--") ? argv[(index += 1)] : true;
  }
  return options;
}

export function runCli(argv = process.argv.slice(2), cwd = process.cwd()) {
  const [command, ...rest] = argv;
  const options = parse(rest);
  const root = ownerRoot(findRoot(cwd));
  const cursor = typeof options.cursor === "string" ? options.cursor : "default";
  if (command === "since") {
    for (const event of since(root, { cursor })) console.log(`${event.at ?? ""} ${event.summary}`);
    return 0;
  }
  if (command === "wait") {
    const timeoutSeconds = Math.min(Math.max(Number(options.timeout) || 3600, 10), 86_400);
    const intervalSeconds = Math.min(Math.max(Number(options.interval) || 5, 1), 300);
    const result = wait(root, { cursor, timeoutSeconds, intervalSeconds });
    if (result.events.length) for (const event of result.events) console.log(`${event.at ?? ""} ${event.summary}`);
    else console.log(result.note);
    return 0;
  }
  console.error("Usage:\n  delivery-events.mjs since [--cursor <name>]\n  delivery-events.mjs wait [--cursor <name>] [--timeout <seconds>] [--interval <seconds>]");
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = runCli();
  } catch (error) {
    console.error(`DeliveryIQ events error: ${error.message}`);
    process.exitCode = 1;
  }
}
