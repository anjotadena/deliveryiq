#!/usr/bin/env node

// Control plane for batch delivery: one plan, few batches, one branch + workspace + review + gate + pull
// request per batch, and a fresh bounded agent context per assignment (references/batch-delivery.md).
//
// It decides everything that needs no judgement: grouping, order, what may run now, where, with which brief,
// which commits belong to which task, what is still missing, and when a worktree can go. The orchestrator asks
// `next` and reads short answers; agents report through `finish` and then end. The delivery graph and the task
// contract are unchanged: one batch is one graph run, and its tasks are the work of the `implement` node.
//
// State: <state>/batch/state.json, events.jsonl, briefs/, handoffs/, archive/. No network access.

import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { redactDeep } from "./handoff-state.mjs";
import { authorizes, resolveMode } from "./lib/permission-policy.mjs";
import { CONTRACT_CAPACITY, DEFAULT_SETTINGS, MODES, asGlobs, canRunBeside, normalizeTasks, planBatches } from "./lib/batch-plan.mjs";
import { sessionUsage } from "./lib/batch-metrics.mjs";
import { WORK_ITEM_REF, normalizeTree, parentPlan } from "./lib/issue-tree.mjs";
import { routeTask } from "./lib/domains.mjs";
import { matchesAny } from "./lib/glob-match.mjs";
import { findRoot, loadConfig, loadContract, now, paths, readJson, withLock, writeJsonAtomic } from "./lib/task-store.mjs";
import { containsChanges, baseRefs, defaultBase, dirtyFiles, git, isAncestor, lines, loadWorkspaces, measure, nul, openWorkspace, rankedBaseRefs, resources, sweep, updateWorkspace } from "./lib/workspaces.mjs";
import { canonical, linkedGitDir, readMarker, writeMarker } from "./lib/workspace-marker.mjs";
import { loadRegistry } from "./verification-registry.mjs";

const SELF = fileURLToPath(import.meta.url);
const HANDOFF_STATUSES = ["completed", "partial", "failed", "blocked"];
// Retrying these cannot help: something outside the task must change first.
const FINAL_CATEGORIES = ["requirements", "authorization", "dependency"];
const CATEGORIES = ["implementation", "test", "environment", "conflict", ...FINAL_CATEGORIES];
const TEST_PATH = /(?:^|\/)(?:tests?|__tests__|specs?|e2e)\/|[._-](?:test|spec|tests)\.\w+$/i;
const GENERATED = /(?:^|\/)(?:[\w.-]*lock(?:\.json|\.yaml|\.yml|b)?|go\.sum)$|\.(?:snap|min\.(?:js|css)|map|svg)$/i;

const files = (root) => {
  const directory = join(paths(root).dir, "batch");
  return { directory, state: join(directory, "state.json"), events: join(directory, "events.jsonl"), briefs: join(directory, "briefs"), handoffs: join(directory, "handoffs"), archive: join(directory, "archive") };
};
const clip = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const texts = (value, count = 12, max = 400) => (Array.isArray(value) ? value : []).map((item) => clip(item, max)).filter(Boolean).slice(0, count);
const slug = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32).replace(/-+$/, "") || "batch";

// ---------------------------------------------------------------------------------------------
// Storage

export function batchSettings(root) {
  const config = loadConfig(root).batch ?? {};
  const settings = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(settings)) {
    const value = config[key];
    if (typeof settings[key] === "number" ? Number.isInteger(value) && value > 0 : key === "mode" ? MODES.includes(value) && !["hotfix", "parent"].includes(value) : ["worktree", "checkout"].includes(value)) settings[key] = value;
  }
  settings.hardContextTokens = Math.max(settings.softContextTokens, settings.hardContextTokens);
  return settings;
}

export function loadPlan(root) {
  const state = readJson(files(root).state, null);
  if (state === null) return null;
  if (!Array.isArray(state.tasks) || !Array.isArray(state.batches) || !/^[0-9a-f]{8}$/.test(String(state.planId))) throw new Error(`${files(root).state} is not a valid delivery plan; refusing to use it.`);
  return state;
}

function requirePlan(root) {
  const state = loadPlan(root);
  if (!state) throw new Error("No delivery plan. Run batch-state.mjs plan first.");
  return state;
}

function event(root, state, value) {
  appendFileSync(files(root).events, `${JSON.stringify(redactDeep({ at: now(), planId: state.planId, ...value }).value)}\n`, { mode: 0o600 });
}

// Paths, refs and commit ids are addresses: redacting part of one would break the delivery. Free text is redacted.
const ADDRESSES = new Set(["workspace", "branch", "base", "baseSha", "head", "cursor", "resumeFrom", "landedAt", "commits", "changedFiles", "paths", "conflicts", "parked", "handoff"]);
function redactState(value) {
  const restore = (original, redacted) => {
    if (Array.isArray(original)) original.forEach((item, index) => restore(item, redacted[index]));
    else if (original && typeof original === "object") for (const [key, child] of Object.entries(original)) {
      if (ADDRESSES.has(key)) redacted[key] = child;
      else restore(child, redacted[key]);
    }
  };
  const copy = redactDeep(value).value;
  restore(value, copy);
  return copy;
}

// Agents finish at the same time, so every change is one locked read-modify-write.
function update(root, mutate, { reopen = false } = {}) {
  return withLock(root, () => {
    const state = requirePlan(root);
    if (reopen && state.status === "completed") state.status = "active";
    if (state.status !== "active") throw new Error(`Delivery plan ${state.planId} is ${state.status}.`);
    const { result, events = [] } = mutate(state);
    state.updatedAt = now();
    writeJsonAtomic(files(root).state, redactState(state));
    for (const item of events) event(root, state, item);
    return result;
  });
}

const taskOf = (state, id) => {
  const task = state.tasks.find((item) => item.id.toLowerCase() === String(id).replace(/^#/, "").toLowerCase());
  if (!task) throw new Error(`No task ${id} in this plan.`);
  return task;
};
const batchOf = (state, id) => {
  const batch = state.batches.find((item) => item.id === id);
  if (!batch) throw new Error(`No batch ${id} in this plan.`);
  return batch;
};
const unitOf = (state, id) => {
  for (const batch of state.batches) {
    const unit = batch.units.find((item) => item.id === id);
    if (unit) return { batch, unit };
  }
  throw new Error(`No assignment ${id} in this plan.`);
};
const open = (task) => ["pending", "retry"].includes(task.status);
// Open, but something it needs was given up, so it can never start.
const dead = (state, task) => task.dependsOn.map((id) => taskOf(state, id)).some((dep) => ["blocked", "deferred"].includes(dep.status) || (open(dep) && dead(state, dep)));
const alive = (state, task) => open(task) && !dead(state, task);
const tasksOf = (state, batch) => batch.taskIds.map((id) => taskOf(state, id));

// ---------------------------------------------------------------------------------------------
// Plan

function contextEstimator(root) {
  let tree = null;
  return (globs) => {
    tree ??= lines(git(root, ["ls-tree", "-r", "-l", "HEAD"], { allowFailure: true })).map((line) => line.match(/^\S+ \S+ \S+\s+(\d+)\t(.+)$/)).filter(Boolean).map((match) => ({ size: Number(match[1]), path: match[2] }));
    const bytes = tree.filter((file) => !GENERATED.test(file.path) && matchesAny(asGlobs(globs), file.path)).reduce((sum, file) => sum + file.size, 0);
    return Math.round(bytes / 4);
  };
}

const REF = WORK_ITEM_REF;
const BRANCH = /^(?!-)(?!.*\.\.)(?!.*\/\/)[\w./-]{1,120}(?<![./])$/;
const refList = (value) => (Array.isArray(value) ? value : []).filter((item) => REF.test(clip(item?.ref, 160))).slice(0, 100).map((item) => ({ ref: clip(item.ref, 160), title: clip(item.title, 160), status: clip(item.status, 40) || null, reason: clip(item.reason, 200) || null }));

// The parent of a parent-mode delivery: its reference, and what the hierarchy holds besides this plan's tasks.
function parentOf(input, branch) {
  const parent = input?.parent;
  const ref = clip(parent?.ref, 160);
  if (!REF.test(ref)) throw new Error('Parent mode needs "parent": { "ref": "#257", "owner/repo#257" or "AB#257", "title": "..." } in the plan (batch-state.mjs tree prints it).');
  if (branch && !BRANCH.test(branch)) throw new Error("--branch must be a plain branch name.");
  return {
    ref, title: clip(parent.title, 160), url: clip(parent.url, 300) || null, repository: clip(parent.repository, 140) || null,
    number: Number(ref.split("#")[1]),
    branch: branch ?? `feature/issue-${ref.split("#")[1]}`,
    // `tree` prints these beside `parent`; accept them inside it too.
    alreadyCompleted: refList(input.alreadyCompleted ?? parent.alreadyCompleted),
    notIncluded: refList(input.notIncluded ?? parent.notIncluded),
  };
}

export function createPlan(root, input, { mode, scope = null, base = null, force = false, branch = null } = {}) {
  const settings = batchSettings(root);
  if (mode !== undefined && mode !== null) {
    if (!MODES.includes(mode)) throw new Error(`--mode must be ${MODES.join(", ")}.`);
    settings.mode = mode;
  }
  const parent = settings.mode === "parent" ? parentOf(input, branch) : null;
  if (branch && !parent) throw new Error("--branch applies to --mode parent only; other modes name their branches.");
  const existing = loadPlan(root);
  if (existing?.status === "active" && !force) throw new Error(`Delivery plan ${existing.planId} is still active. Continue it with \`next\`, or end it with \`abort --reason\`.`);
  const highRiskPaths = loadConfig(root).autonomy?.highRiskPaths ?? [];
  const classify = ({ task, paths: globs }) => {
    const routed = routeTask({ task, paths: globs, highRiskPaths });
    return { ...routed.risk, security: routed.capabilities.some((item) => item.capability === "security-review") };
  };
  let tasks = normalizeTasks(input?.tasks ?? input, { classify, estimate: contextEstimator(root) });
  let outOfScope = [];
  if (scope) {
    const wanted = scope.toLowerCase();
    const inScope = new Set(tasks.filter((task) => task.domain === wanted || task.paths.some((path) => path.toLowerCase().split(/[\\/]/).includes(wanted))).map((task) => task.id));
    if (!inScope.size) throw new Error(`No task belongs to scope "${scope}". Task domains: ${[...new Set(tasks.map((task) => task.domain ?? "none"))].join(", ")}.`);
    const outside = tasks.filter((task) => inScope.has(task.id)).flatMap((task) => task.dependsOn).filter((id) => !inScope.has(id));
    if (outside.length) throw new Error(`Scope "${scope}" leaves out ${[...new Set(outside)].join(", ")}, which its tasks depend on. Widen the scope or drop the dependency.`);
    outOfScope = tasks.filter((task) => !inScope.has(task.id)).map(({ id, title }) => ({ id, title }));
    tasks = tasks.filter((task) => inScope.has(task.id)).map((task) => ({ ...task, relatedTo: task.relatedTo.filter((id) => inScope.has(id)) }));
  }
  if (parent) {
    // One contract holds the whole parent; a parent above its capacity would lose criteria silently.
    const criteria = tasks.reduce((sum, task) => sum + task.criteria.length, 0);
    if (criteria > CONTRACT_CAPACITY) throw new Error(`Parent ${parent.ref} has ${criteria} acceptance criteria; one pull request's contract holds ${CONTRACT_CAPACITY}. Ask the user to narrow the parent (--scope, or leave sub-issues out with a reason) before planning.`);
  }
  const baseName = base ?? defaultBase(root) ?? git(root, ["symbolic-ref", "--short", "-q", "HEAD"], { allowFailure: true });
  if (!baseName) throw new Error("Cannot tell which branch to build on; pass --base <branch>.");
  const ref = rankedBaseRefs(root, baseName)[0];
  if (!ref) throw new Error(`Base branch ${baseName} does not exist.`);

  const state = {
    version: 1,
    planId: randomUUID().slice(0, 8),
    status: "active",
    goal: clip(input?.goal, 600) || null,
    mode: settings.mode,
    scope,
    ...(parent ? { parent } : {}),
    settings,
    base: baseName.replace(/^origin\//, ""),
    baseSha: git(root, ["rev-parse", ref]),
    tasks: tasks.map((task) => ({ ...task, status: "pending", attempts: 0, commits: [], changedFiles: [], handoff: null, failures: [] })),
    batches: planBatches(tasks, settings).map((batch) => (parent ? { ...batch, title: clip(`${parent.ref} ${parent.title}`, 160), branch: parent.branch } : batch)),
    outOfScope,
    sessions: process.env.CLAUDE_CODE_SESSION_ID ? [process.env.CLAUDE_CODE_SESSION_ID] : [],
    createdAt: now(),
    updatedAt: now(),
  };
  const target = files(root);
  withLock(root, () => {
    if (existing) writeJsonAtomic(join(target.archive, `${existing.planId}.json`), existing);
    mkdirSync(target.directory, { recursive: true });
    for (const directory of [target.briefs, target.handoffs]) rmSync(directory, { recursive: true, force: true });
    writeFileSync(target.events, "", { mode: 0o600 });
    writeJsonAtomic(target.state, redactState(state));
    event(root, state, { type: "plan.created", mode: state.mode, tasks: tasks.length, batches: state.batches.length });
  });
  return summarize(root, state);
}

function warningsFor(state) {
  const warnings = [];
  for (const batch of state.batches) {
    if (batch.oversized && state.parent) warnings.push(`${state.parent.ref} is above the review budget (${batch.effort} of ${state.settings.reviewBudget} points) as one pull request: ask the user to accept one large pull request or narrow the parent; do not split it on your own`);
    else if (batch.oversized) warnings.push(`${batch.id} is above the review budget even on its own: split ${batch.taskIds.join(", ")} into smaller tasks if it can be`);
    for (const unit of batch.units) if (unit.estimatedTokens > state.settings.hardContextTokens) warnings.push(`${unit.id} covers about ${Math.round(unit.estimatedTokens / 1000)}k tokens of source (estimate from file sizes): narrow its paths or split it`);
  }
  for (const task of state.tasks) if (!task.paths.length) warnings.push(`${task.id} lists no paths, so it cannot run beside another task`);
  return warnings;
}

/**
 * A task's delivery stage, derived from state other commands already own (nothing extra is stored):
 * pending → ready → implementing → verified → integrated → delivered, or blocked / deferred.
 * Verified: its handoff passed `finish` (criteria met, checks recorded). Integrated: its commits are on the batch
 * branch. Delivered: the batch's pull request merged (`landed`), not merely opened.
 */
export function stageOf(state, task) {
  if (["blocked", "deferred"].includes(task.status)) return task.status;
  const batch = state.batches.find((item) => item.taskIds.includes(task.id));
  const unit = batch?.units.find((item) => item.taskIds.includes(task.id));
  if (task.status === "completed") return batch?.status === "landed" ? "delivered" : unit?.status === "finished" || unit?.status === "conflict" ? "verified" : "integrated";
  if (unit?.status === "running" && unit.remaining?.includes(task.id)) return "implementing";
  // A failed attempt with budget left is ready again; one that exhausted it is `blocked` (above).
  return task.dependsOn.every((id) => taskOf(state, id).status === "completed") ? "ready" : "pending";
}

export function planStatus(root) {
  const state = loadPlan(root);
  return state ? summarize(root, state) : { status: "none" };
}

function summarize(root, state) {
  return {
    planId: state.planId,
    status: state.status,
    mode: state.mode,
    ...(state.parent ? { parent: { ref: state.parent.ref, title: state.parent.title, branch: state.parent.branch, ...closingRefs(state) } } : {}),
    base: state.base,
    stages: Object.fromEntries(state.tasks.map((task) => [task.source ?? task.id, stageOf(state, task)])),
    tasks: state.tasks.length,
    pullRequests: state.batches.length,
    batches: state.batches.map((batch) => ({
      id: batch.id, title: batch.title, status: batch.status, risk: batch.risk, why: batch.reasons, ...(batch.concerns?.length ? { concerns: batch.concerns } : {}), ...(batch.dependsOn.length ? { dependsOn: batch.dependsOn } : {}), ...(batch.stacksOn.length ? { stacksOn: batch.stacksOn } : {}), ...(batch.branch ? { branch: batch.branch } : {}), ...(batch.pr ? { pr: batch.pr } : {}),
      assignments: batch.units.map((unit) => `${unit.id}: ${unit.taskIds.map((id) => `${id} (${taskOf(state, id).status})`).join(", ")}${unit.dependsOn.length ? ` after ${unit.dependsOn.join(", ")}` : ""}`),
    })),
    ...(state.outOfScope.length ? { outOfScope: state.outOfScope } : {}),
    warnings: warningsFor(state),
  };
}

// ---------------------------------------------------------------------------------------------
// Batches: start, deliver, land

const settled = (batch) => ["delivered", "landed"].includes(batch.status);
const closed = (batch) => settled(batch) || ["blocked", "deferred"].includes(batch.status);

// The batch branch as it is now, or its delivered head once somebody deleted the branch.
const tip = (root, batch) => git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${batch.branch}`], { allowFailure: true }) ?? batch.head;

// A batch builds on the base branch, or on the branch of an earlier batch that has not landed yet.
function startPoint(root, state, batch) {
  const before = [...batch.dependsOn, ...batch.stacksOn].map((id) => batchOf(state, id)).filter(settled);
  const refs = rankedBaseRefs(root, state.base);
  // Landing in the base was proven once and stays true; a pull request merged into another batch branch is not that.
  const has = (item, ref) => (item.landedAt && isAncestor(root, item.landedAt, ref)) || containsChanges(root, tip(root, item), ref);
  const unlanded = before.filter((item) => !refs.some((ref) => has(item, ref)));
  if (!unlanded.length) {
    const ref = refs.find((candidate) => before.every((item) => has(item, candidate)));
    if (!ref) throw new Error(`No single ref of ${state.base} contains ${before.map((item) => item.id).join(" and ")} in this clone. Bring the local branch and its remote up to date, then retry.`);
    return { sha: git(root, ["rev-parse", ref]), base: state.base };
  }
  const top = unlanded.find((item) => unlanded.every((other) => isAncestor(root, tip(root, other), tip(root, item))));
  if (!top) throw new Error(`${batch.id} builds on ${unlanded.map((item) => item.id).join(" and ")}, which are separate open branches. Land one of them first.`);
  return { sha: tip(root, top), base: top.status === "landed" ? top.base : top.branch };
}

export function startBatch(root, batchId) {
  const state = requirePlan(root);
  const batch = batchOf(state, batchId);
  if (closed(batch)) throw new Error(`${batch.id} is ${batch.status}.`);
  const other = state.batches.find((item) => item.status === "active" && item.id !== batch.id);
  if (other) throw new Error(`${other.id} is still in progress; one batch is delivered at a time.`);
  for (const id of batch.dependsOn) if (!settled(batchOf(state, id))) throw new Error(`${batch.id} depends on ${id}, which is ${batchOf(state, id).status}.`);

  if (batch.status === "active" && batch.workspace && existsSync(batch.workspace) && (batch.workspace === root || readMarker(batch.workspace))) {
    return { batch: batch.id, workspace: batch.workspace, reused: true, branch: batch.branch, base: batch.base, stacked: batch.base !== state.base, contractFile: join(files(root).directory, `contract-${batch.id}.json`), cleaned: [] };
  }
  // Free what earlier deliveries no longer need before asking for more space.
  const cleaned = sweep(root);
  const from = batch.baseSha ? { sha: batch.baseSha, base: batch.base } : startPoint(root, state, batch);
  const name = `${slug(batch.title)}-${state.planId}-${batch.id.toLowerCase()}`;
  const branch = batch.branch ?? `deliveryiq/batch/${name}`;
  let workspace;
  let reused;
  if (state.settings.workspace === "checkout" || linkedGitDir(root)) {
    // The current checkout is already a separate worktree, or the repository asked to work in place.
    if (git(root, ["symbolic-ref", "--short", "-q", "HEAD"], { allowFailure: true }) !== branch) {
      if (dirtyFiles(root).length) throw new Error("This checkout has uncommitted changes, so it cannot switch to the batch branch. Commit them, or use a batch worktree.");
      git(root, git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { allowFailure: true }) ? ["switch", branch] : ["switch", "-c", branch, from.sha]);
    }
    workspace = root;
    reused = true;
    updateWorkspace(root, root, { role: "checkout", branch, base: state.base, batchId: batch.id, planId: state.planId, status: "active" });
  } else {
    ({ path: workspace, reused } = openWorkspace(root, { name, branch, baseSha: from.sha, base: state.base, role: "batch", batchId: batch.id, planId: state.planId }));
  }
  const seed = contractSeed(state, batch, workspace === root ? null : workspace);
  const seedFile = join(files(root).directory, `contract-${batch.id}.json`);
  writeJsonAtomic(seedFile, redactState(seed));
  update(root, (current) => {
    Object.assign(batchOf(current, batch.id), { status: "active", branch, base: from.base, baseSha: from.sha, workspace, startedAt: batch.startedAt ?? now() });
    return { events: [{ type: "batch.started", batch: batch.id, branch, reusedWorkspace: reused }] };
  });
  return { batch: batch.id, workspace, reused, branch, base: from.base, stacked: from.base !== state.base, contractFile: seedFile, cleaned: cleaned.removed.map((item) => item.path) };
}

// One contract per batch: the gate, the plan review and the diff review then cover the batch as a whole.
function contractSeed(state, batch, workspace) {
  const tasks = tasksOf(state, batch);
  const unique = (values) => [...new Set(values)].slice(0, CONTRACT_CAPACITY);
  return {
    outcome: clip(tasks.length === 1 ? tasks[0].title : `${batch.title}: ${tasks.map((task) => `${task.id} ${task.title}`).join("; ")}`, 600),
    scenario: clip(tasks.length === 1 ? tasks[0].description : state.goal ?? "", 600),
    type: tasks.every((task) => task.type === tasks[0].type) && (tasks[0].type !== "bugfix" || tasks.length === 1) ? tasks[0].type : "feature",
    source: `delivery plan ${state.planId} ${batch.id}`,
    scope: unique(tasks.map((task) => `${task.id}: ${task.title}`)),
    constraints: unique(tasks.flatMap((task) => task.constraints)),
    criteria: tasks.flatMap((task) => task.criteria),
    likelyFiles: unique(tasks.flatMap((task) => task.paths)),
    workspace,
  };
}

// "https://github.com/o/r/pull/12", "o/r#12", "#12" and "12" name the same pull request.
const prNumber = (value) => clip(value, 300).match(/(?:\/pull\/|#|^)(\d+)\/?$/)?.[1] ?? clip(value, 300);

export function markDelivered(root, batchId, { pr, head, replace = false }) {
  if (!clip(pr, 300)) throw new Error("--pr <url or number> is required.");
  const state = requirePlan(root);
  const batch = batchOf(state, batchId);
  // One delivery unit, one pull request: a resumed run updates the recorded one instead of opening another.
  if (batch.pr && prNumber(batch.pr) !== prNumber(pr) && !replace) throw new Error(`${batch.id} already has pull request ${batch.pr}. Push to ${batch.branch} to update it. Pass --replace only when that pull request was closed without merging.`);
  // Repeatable: a CI or review fix moves the head after the pull request was opened.
  if (!["active", "delivered"].includes(batch.status)) throw new Error(`${batch.id} is ${batch.status}, not active.`);
  const pending = batch.units.filter((unit) => !["integrated", "blocked"].includes(unit.status));
  if (pending.length) throw new Error(`${batch.id} still has open assignments: ${pending.map((unit) => unit.id).join(", ")}.`);
  const current = git(batch.workspace, ["rev-parse", "HEAD"]);
  if (head && git(root, ["rev-parse", head], { allowFailure: true }) !== current) throw new Error(`The submitted head ${head} is not the batch head ${current}.`);
  if (dirtyFiles(batch.workspace).length) throw new Error("The batch workspace has uncommitted changes that are not in the pull request.");
  updateWorkspace(root, batch.workspace, { status: "delivered", deliveredHead: current, sizeBytes: batch.workspace === root ? null : measure(batch.workspace, { budgetMs: 20_000 }).bytes });
  return update(root, (next) => {
    Object.assign(batchOf(next, batchId), { status: "delivered", pr: clip(pr, 300), head: current, deliveredAt: now() });
    if (next.batches.every(closed)) next.status = "completed";
    return { result: { batch: batchId, status: "delivered", head: current, plan: next.status }, events: [{ type: "batch.delivered", batch: batchId, pr: clip(pr, 300) }] };
  }, { reopen: true });
}

/**
 * After the pull request merged. `merged` names the merge or squash commit; the claim is checked against Git.
 * `into` names the branch the pull request targeted when it is not the plan base (for example a long-lived
 * feature branch); the batch then counts as landed there, and later batches still prove their own base.
 */
export function markLanded(root, batchId, { merged = null, into = null } = {}) {
  const state = requirePlan(root);
  const batch = batchOf(state, batchId);
  if (batch.status === "landed") return { batch: batchId, status: "landed", already: true, landedAt: batch.landedAt ?? null, ...(batch.landedInto ? { landedInto: batch.landedInto } : {}) };
  if (batch.status === "active" && batch.pr === undefined) throw new Error(`${batch.id} has no recorded pull request; run \`delivered\` first.`);
  if (!batch.head) throw new Error(`${batch.id} was never delivered.`);
  const target = into ? clip(into, 200).replace(/^origin\//, "") : null;
  if (target && !/^[\w./-]+$/.test(target)) throw new Error("--into must be a branch name.");
  const head = tip(root, batch); // includes fixes committed after the pull request was opened
  const targetRefs = target ? baseRefs(root, target) : [];
  if (target && !targetRefs.length) throw new Error(`Branch ${target} is not known in this clone. Run git fetch, then retry.`);
  const refs = [...baseRefs(root, state.base), ...(batch.base === state.base ? [] : baseRefs(root, batch.base)), ...targetRefs];
  const names = [state.base, ...(batch.base === state.base ? [] : [batch.base]), ...(target ? [target] : [])].join(" or ");
  if (merged) {
    const sha = git(root, ["rev-parse", "--verify", "--quiet", `${merged}^{commit}`], { allowFailure: true });
    if (!sha || !refs.some((ref) => isAncestor(root, sha, ref))) throw new Error(`${merged} is not on ${names} in this clone. Run git fetch (or pass --into <branch> the pull request targeted), then retry.`);
    if (!containsChanges(root, head, sha)) throw new Error(`${merged} does not contain the changes of ${batch.id}; its worktree is kept.`);
  } else if (!refs.some((ref) => containsChanges(root, head, ref))) {
    throw new Error(`${batch.id} is not in ${names} as far as this clone knows. Run git fetch, pass --merged <commit>, or --into <branch> when the pull request targeted another branch.`);
  }
  const landedInto = target && target !== state.base && targetRefs.some((ref) => (merged ? isAncestor(root, merged, ref) : containsChanges(root, head, ref))) ? target : null;
  // Remember where it is in the base branch; nothing when it was merged into another batch's branch.
  // The tracked remote comes first: a local branch may hold commits that were never pushed.
  const inBase = rankedBaseRefs(root, state.base).find((ref) => (merged ? isAncestor(root, merged, ref) : containsChanges(root, head, ref)));
  const landedAt = inBase ? git(root, ["rev-parse", merged ? `${merged}^{commit}` : inBase]) : null;
  if (existsSync(batch.workspace)) updateWorkspace(root, batch.workspace, { status: "landed", landedHead: head });
  withLock(root, () => {
    const current = requirePlan(root);
    const record = batchOf(current, batchId);
    if (record.status === "landed") return; // recorded meanwhile by another session
    Object.assign(record, { status: "landed", head, landedAt, ...(landedInto ? { landedInto } : {}) });
    writeJsonAtomic(files(root).state, redactState(current));
    event(root, current, { type: "batch.landed", batch: batchId, ...(landedInto ? { into: landedInto } : {}) });
  });
  // Closing keywords act only on a merge into the default branch; elsewhere the orchestrator closes them itself.
  const closing = state.parent ? closingRefs(state).closes : [];
  // DeliveryIQ never closes or resolves a work item itself (references/github-mcp.md, azure-devops-mcp.md): it reads
  // them back and reports the ones still open for the user to close.
  const outside = Boolean(landedInto) || state.base !== defaultBase(root);
  const reconcile = closing.length ? { closeIssues: closing, how: `Read each back.${outside ? " The merge was not into the default branch, so closing keywords did not act." : ""} Report any still open to the user to close; never close or resolve one yourself. Azure DevOps items (AB#) close through Azure Boards or the user.` } : {};
  return { batch: batchId, status: "landed", ...(landedInto ? { landedInto } : {}), ...reconcile, cleanup: sweep(root) };
}

// ---------------------------------------------------------------------------------------------
// Scheduling

const runnable = (state, task) => open(task) && task.dependsOn.every((id) => taskOf(state, id).status === "completed");

// What may start now. The first assignment always works in the batch workspace; another gets its own worktree
// only when its files are known and disjoint, the work is large enough to repay it, and the machine can afford it.
// Interrupted work in the batch workspace owns it: nothing else runs, or is merged, there until it is resumed.
const heldBy = (batch) => batch.units.find((unit) => unit.status === "pending" && unit.interrupted && unit.place === "batch") ?? null;

function schedule(root, state, batch) {
  const running = batch.units.filter((unit) => unit.status === "running");
  const ready = batch.units.filter((unit) => unit.status === "pending"
    && unit.dependsOn.every((id) => ["integrated", "blocked"].includes(batch.units.find((other) => other.id === id).status))
    && unit.taskIds.some((id) => runnable(state, taskOf(state, id))));
  ready.sort((a, b) => Number(Boolean(b.interrupted)) - Number(Boolean(a.interrupted)));
  const launch = [];
  const held = heldBy(batch);
  let mainFree = !held && !running.some((unit) => unit.place === "batch") && !batch.units.some((unit) => unit.status === "finished");
  if (held && ready.includes(held)) launch.push({ unit: held, place: "batch" });
  let extra = null;
  let note = null;
  for (const unit of ready) {
    if (unit === held) continue;
    const beside = [...running, ...launch.map((item) => item.unit)];
    if (!beside.length && mainFree) {
      launch.push({ unit, place: "batch" });
      mainFree = false;
      continue;
    }
    if (beside.length >= state.settings.maxParallel || !canRunBeside(unit, beside)) continue;
    if (mainFree && unit.place !== "slot") {
      launch.push({ unit, place: "batch" });
      mainFree = false;
      continue;
    }
    if (extra === null) {
      const available = resources(root, { ref: batch.branch });
      extra = available.extraWorktrees;
      if (!extra) note = `sequential: ${available.level === "ok" ? "not enough free memory for another agent" : `disk space is ${available.level}`}`;
    }
    if (extra > 0) {
      launch.push({ unit, place: "slot" });
      extra -= 1;
    }
  }
  return { running, launch, note };
}

// Commits on the batch branch that no task recorded: fixes after the review, documentation, reverts. They ship
// too, so they are shown instead of being left to chance.
function unattributed(root, state, batch) {
  const owned = new Set(tasksOf(state, batch).flatMap((task) => task.commits));
  return lines(git(batch.workspace && existsSync(batch.workspace) ? batch.workspace : root, ["log", "--no-merges", "--reverse", "--format=%H %s", `${batch.baseSha}..${batch.branch}`], { allowFailure: true })).filter((line) => !owned.has(line.split(" ")[0])).map((line) => `${line.slice(0, 10)} ${line.slice(line.indexOf(" ") + 1)}`);
}

/** The single question the orchestrator asks between steps. Answers are short on purpose. */
export function nextStep(root) {
  let state = requirePlan(root);
  if (state.status !== "active") return { action: "done", plan: state.status, batches: state.batches.map(({ id, status, pr }) => ({ id, status, pr })) };
  const active = state.batches.find((batch) => batch.status === "active");
  if (!active) {
    // A batch whose prerequisite was given up cannot start; say so instead of dropping it.
    const stuck = state.batches.filter((batch) => batch.status === "pending" && batch.dependsOn.some((id) => ["blocked", "deferred"].includes(batchOf(state, id).status)));
    if (stuck.length) {
      update(root, (current) => {
        for (const { id } of stuck) {
          const batch = batchOf(current, id);
          batch.status = "deferred";
          for (const task of tasksOf(current, batch)) Object.assign(task, { status: "deferred", reason: "a batch it depends on was not delivered" });
        }
        if (current.batches.every(closed)) current.status = "completed";
        return { events: stuck.map(({ id }) => ({ type: "batch.deferred", batch: id })) };
      });
      return nextStep(root);
    }
    const batch = state.batches.find((item) => item.status === "pending");
    return batch ? { action: "start-batch", batch: batch.id, title: batch.title, risk: batch.risk } : { action: "done", plan: state.status };
  }
  const conflict = active.units.find((unit) => unit.status === "conflict");
  if (conflict) return { action: "resolve-conflict", assignment: conflict.id, workspace: conflict.workspace, files: conflict.conflicts, how: `In a fresh agent: merge ${active.branch} into ${conflict.branch} in that workspace, resolve by intent, run the affected checks, commit, then run \`integrate ${conflict.id}\`.` };

  const { running, launch, note } = schedule(root, state, active);
  const finished = active.units.filter((unit) => unit.status === "finished");
  if (finished.length && !heldBy(active) && !running.some((unit) => unit.place === "batch")) return { action: "integrate", assignments: finished.map((unit) => unit.id) };
  if (launch.length) return { action: "run", assignments: launch.map(({ unit, place }) => ({ id: unit.id, tasks: unit.taskIds.filter((id) => open(taskOf(state, id))), execution: unit.execution, workspace: place === "batch" ? "batch" : "extra worktree" })), running: running.map((unit) => unit.id), ...(note ? { note } : {}) };
  if (running.length) return { action: "wait", running: running.map((unit) => ({ id: unit.id, unfinished: unit.remaining })), how: "If the agent of one of these has ended or this is a new session, run `release <assignment>`." };

  let leftovers = tasksOf(state, active).filter((task) => ["blocked", "deferred"].includes(task.status) && task.commits.length && !task.partialDecision);
  // Commits of a stopped worktree assignment that were never merged are not in the pull request at all.
  const apart = leftovers.filter((task) => !task.commits.some((sha) => isAncestor(root, sha, active.branch)));
  if (apart.length) {
    update(root, (current) => {
      for (const { id } of apart) taskOf(current, id).partialDecision = `not merged, saved on ${active.units.find((unit) => unit.taskIds.includes(id)).branch}`;
      return { events: apart.map(({ id }) => ({ type: "task.partial-resolved", task: id })) };
    });
    leftovers = leftovers.filter((task) => !apart.includes(task));
    state = requirePlan(root);
  }
  if (leftovers.length) return { action: "resolve-partial", tasks: leftovers.map(({ id, commits }) => ({ id, commits })), how: "These tasks stopped with commits on the batch branch. Revert the commits and run `partial <task> --reverted`, or keep them with `partial <task> --keep <reason>` when they are complete and safe alone." };

  const waiting = tasksOf(state, active).filter(open);
  if (waiting.length) {
    update(root, (current) => {
      for (const { id } of waiting) Object.assign(taskOf(current, id), { status: "deferred", reason: "a task it depends on is not completed" });
      for (const unit of batchOf(current, active.id).units) if (unit.status === "pending") unit.status = "blocked";
      return { events: waiting.map(({ id }) => ({ type: "task.deferred", task: id })) };
    });
    state = requirePlan(root);
  }
  const tasks = tasksOf(state, active);
  const open_ = tasks.filter((task) => task.status !== "completed").map(({ id, status, reason }) => ({ id, status, reason }));
  const extra = unattributed(root, state, active);
  if (!tasks.some((task) => task.status === "completed")) {
    update(root, (current) => {
      batchOf(current, active.id).status = "blocked";
      if (current.batches.every(closed)) current.status = "completed";
      return { events: [{ type: "batch.blocked", batch: active.id }] };
    });
    updateWorkspace(root, active.workspace, { status: "blocked" });
    return { action: "batch-blocked", batch: active.id, tasks: open_ };
  }
  return { action: "validate", batch: active.id, workspace: active.workspace, range: `${active.baseSha.slice(0, 12)}..${git(active.workspace, ["rev-parse", "--short=12", "HEAD"])}`, notDelivered: open_, ...(extra.length ? { commitsWithoutTask: extra } : {}), ...(active.pr ? { pullRequest: active.pr } : {}), how: `All assignments are integrated. Continue the graph: test, verify, one consolidated review (\`review-plan\`), then ${active.pr ? `push to ${active.branch} and update pull request ${active.pr} (never open another)` : "one pull request (`pr-body`, `delivered`)"}.` };
}

// ---------------------------------------------------------------------------------------------
// Assignments

// The commit guard asks the user before commits the contract does not cover. Commands here commit without
// passing through that guard, so they apply the same rule themselves.
function requireCommitGrant(root) {
  const contract = loadContract(root);
  if (contract?.status === "active" && !authorizes(resolveMode(root).mode, contract, "local-commit")) throw new Error("Strict permission mode: the task contract does not authorize local commits. After the user agreed, run task-contract.mjs authorize local-commit --source user-message.");
}

export function claim(root, unitId) {
  const state = requirePlan(root);
  const { batch, unit } = unitOf(state, unitId);
  if (batch.status !== "active") throw new Error(`${batch.id} is ${batch.status}; run \`start ${batch.id}\` first.`);
  requireCommitGrant(root);
  const plan = schedule(root, state, batch);
  const slotInUse = unit.place === "slot" && unit.workspace && existsSync(unit.workspace);
  const item = plan.launch.find((candidate) => candidate.unit.id === unit.id);
  if (!item) throw new Error(`${unit.id} cannot start now (${unit.status}${plan.running.length ? `; running: ${plan.running.map((other) => other.id).join(", ")}` : ""}). Ask \`next\`.`);
  // Unfinished work stays where it is: a retry of a worktree assignment continues in that worktree.
  const place = slotInUse ? "slot" : item.place;
  let workspace = batch.workspace;
  let branch = batch.branch;
  if (place === "slot") {
    if (slotInUse) ({ workspace, branch } = unit);
    else {
      const taken = new Set(batch.units.filter((other) => other.place === "slot" && ["running", "finished", "conflict"].includes(other.status)).map((other) => canonical(other.workspace)));
      const idle = loadWorkspaces(root).find((entry) => entry.role === "parallel" && entry.planId === state.planId && entry.status === "integrated" && !taken.has(canonical(entry.path)) && existsSync(entry.path));
      const name = idle ? idle.path.split(/[\\/]/).at(-1) : `${state.planId}-${batch.id.toLowerCase()}-x${1 + batch.units.filter((other) => other.place === "slot").length}`;
      // Parent mode names task branches after the parent and the first sub-issue: task/257-258.
      const retried = unit.attempts ? `-r${unit.attempts}` : "";
      branch = state.parent ? `task/${state.parent.number}-${slug(unit.taskIds[0])}${retried}` : `deliveryiq/unit/${state.planId}-${unit.id.toLowerCase()}${retried}`;
      workspace = openWorkspace(root, { name, branch, baseSha: git(batch.workspace, ["rev-parse", "HEAD"]), base: batch.branch, role: "parallel", batchId: batch.id, planId: state.planId }).path;
    }
  }
  if (!unit.interrupted && dirtyFiles(workspace).length) throw new Error(`${workspace} has uncommitted changes that no assignment owns: ${dirtyFiles(workspace).slice(0, 3).join(", ")}. Commit or remove them first.`);
  const head = git(workspace, ["rev-parse", "HEAD"]);
  const remaining = unit.taskIds.filter((id) => alive(state, taskOf(state, id)));
  const claimed = update(root, (current) => {
    const target = unitOf(current, unitId).unit;
    if (target.status !== "pending") throw new Error(`${unitId} was claimed by another process.`);
    const resumed = Boolean(target.interrupted) && canonical(target.workspace) === canonical(workspace);
    Object.assign(target, { status: "running", place, workspace, branch, cursor: head, resumeFrom: resumed ? target.resumeFrom : null, remaining, attempts: target.attempts + 1, startedAt: now() });
    if (process.env.CLAUDE_CODE_SESSION_ID && !current.sessions.includes(process.env.CLAUDE_CODE_SESSION_ID)) current.sessions.push(process.env.CLAUDE_CODE_SESSION_ID);
    return { result: { ...target, resumed }, events: [{ type: "unit.started", unit: unitId, tasks: remaining, execution: target.execution, place, resumed }] };
  });
  guardParallel(root, unitId);
  updateWorkspace(root, workspace, { status: "active" });
  const brief = join(files(root).briefs, `${unitId}.md`);
  mkdirSync(dirname(brief), { recursive: true });
  writeFileSync(brief, renderBrief(root, requirePlan(root), batch, claimed), { mode: 0o600 });
  return { assignment: unitId, execution: claimed.execution, brief, workspace, tasks: remaining, prompt: `Read ${brief} and carry out that assignment. It is self-contained. Reply with one line per task: id, status, and the blocker if any.` };
}

// While assignments run side by side, each workspace denies edits to the files the others own.
function guardParallel(root, startedId = null) {
  const state = requirePlan(root);
  const batch = state.batches.find((item) => item.status === "active");
  const running = batch?.units.filter((unit) => unit.status === "running" || unit.id === startedId) ?? [];
  const places = new Map();
  if (batch && batch.workspace !== root) places.set(canonical(batch.workspace), { workspace: batch.workspace, unit: null });
  for (const unit of batch?.units ?? []) if (unit.place === "slot" && unit.workspace) places.set(canonical(unit.workspace), { workspace: unit.workspace, unit: null });
  for (const unit of running) if (places.has(canonical(unit.workspace))) places.get(canonical(unit.workspace)).unit = unit;
  for (const { workspace, unit } of places.values()) {
    const marker = existsSync(workspace) ? readMarker(workspace) : null;
    if (!marker) continue;
    const others = running.filter((other) => other !== unit);
    writeMarker(workspace, { ...marker, guard: unit && others.length ? { workstreamId: unit.id, module: unit.taskIds.join(", "), write: ["**"], deny: asGlobs(others.flatMap((other) => other.paths)) } : null });
  }
}

function renderBrief(root, state, batch, unit) {
  const command = `node "${SELF.replace(/\\/g, "/")}"`;
  const at = `--root "${root.replace(/\\/g, "/")}"`;
  const tasks = unit.remaining.map((id) => taskOf(state, id));
  const out = [
    `# Assignment ${unit.id}`,
    "",
    `Work only in \`${unit.workspace.replace(/\\/g, "/")}\` (branch \`${unit.branch}\`). Use absolute paths there, and \`git -C\` or \`cd\` in every command. Do not edit any other checkout, create worktrees, push, merge, rebase, stash or reset.`,
    "",
    "The repository's own instructions and rules apply in full. Read only what these tasks need: start from the paths below, search before reading, read large files by range.",
    "",
    "Before installing anything, run " + `\`node "${join(dirname(SELF), "worktree.mjs").replace(/\\/g, "/")}" deps "${unit.workspace.replace(/\\/g, "/")}"\`` + ". `valid` means the dependencies are already there. Otherwise install once with the repository's command, if a check needs them, and run the same command with `--record`.",
    "",
  ];
  if (unit.resumed) out.push(`An earlier agent was interrupted here. Inspect \`git log ${(unit.resumeFrom ?? unit.cursor).slice(0, 12)}..HEAD\` and the uncommitted files first, and continue that work instead of redoing it.`, "");
  for (const task of tasks) {
    out.push(`## ${task.id}: ${task.title}`, "");
    if (task.description) out.push(task.description, "");
    out.push("Acceptance criteria:", ...task.criteria.map((item) => `- ${item.id}: ${item.text}${item.checks.length ? ` (checks: ${item.checks.join(", ")})` : ""}`), "");
    if (task.paths.length) out.push(`Likely files: ${task.paths.map((path) => `\`${path}\``).join(", ")}`);
    if (task.hints.length) out.push(`Start from: ${task.hints.join("; ")}`);
    if (task.constraints.length) out.push(`Constraints: ${task.constraints.join("; ")}`);
    if (task.decisions.length) out.push(`Decided already: ${task.decisions.join("; ")}`);
    if (task.checks.length) out.push(`Targeted checks: ${task.checks.map((check) => `\`${check}\``).join(", ")}`);
    if (task.security) out.push("Security-relevant: keep authorization, validation and tenant or object isolation intact, and test the denied case.");
    if (task.type === "bugfix") out.push("Bug fix: show the regression test failing on the unfixed code first, and name it in `regression`.");
    for (const id of task.dependsOn) {
      const done = taskOf(state, id);
      if (done.status === "completed") out.push(`Builds on ${id}: ${done.summary} Files: ${done.changedFiles.slice(0, 8).join(", ")}.${done.decisions?.length ? ` Keep: ${done.decisions.slice(0, 4).join("; ")}.` : ""}`);
    }
    const last = task.failures.at(-1);
    if (last) out.push(`Previous attempt (${last.status}): ${last.summary}${last.nextActions?.length ? ` Next: ${last.nextActions.join("; ")}.` : ""} Use a different approach to what failed.${last.parked ? ` Its uncommitted work is saved as \`${last.parked}\`; inspect it with \`git show ${last.parked}\`.` : ""}`);
    out.push("");
  }
  out.push(
    "## For each task, in the order above",
    "",
    "1. Implement the smallest complete change, with tests for changed behavior.",
    "2. Run only the checks that cover it. The full suite runs once for the whole batch later.",
    `3. Commit it as its own atomic commit or commits, following the repository's message convention and naming the task id. One commit never covers two tasks. Never commit secrets or files under \`.claude/deliveryiq/\`.`,
    `4. Record the result, then go on to the next task: \`${command} finish <task> --file <handoff.json> ${at}\` (or \`--file -\` for stdin). Write the file outside the repository.`,
    "",
    "```json",
    JSON.stringify({ status: "completed", summary: "one or two sentences", criteria: [{ id: "AC1", status: "met", evidence: "test name or observed behavior" }], validation: [{ command: "...", result: "pass" }], decisions: [], risks: [], remaining: [], nextActions: [] }),
    "```",
    "",
    `\`status\` is completed, partial, failed or blocked. If it is not completed, add \`category\` (${CATEGORIES.join(", ")}), \`signature\` (a short stable name for the failure) and \`nextActions\`. The script finds the commits and files itself and rejects a claim it cannot confirm. Do not paste logs or source.`,
    "",
    `Keep this context below about ${Math.round(state.settings.softContextTokens / 1000)}k tokens. If the work will not fit, stop at a coherent point, commit it, finish the task as \`partial\` and end; a fresh agent continues. Never repeat a failing command without changing something first. When every task is recorded, end.`,
    "",
  );
  return out.join("\n");
}

function parseHandoff(raw, task) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("The handoff must be a JSON object.");
  const status = raw.status;
  if (!HANDOFF_STATUSES.includes(status)) throw new Error(`status must be ${HANDOFF_STATUSES.join(", ")}.`);
  const handoff = {
    taskId: task.id,
    status,
    summary: clip(raw.summary, 600),
    criteria: (Array.isArray(raw.criteria) ? raw.criteria : []).slice(0, CONTRACT_CAPACITY).map((item) => {
      const id = clip(item?.id, 60);
      return { id: id.startsWith(`${task.id}.`) ? id : `${task.id}.${id}`, status: item?.status, evidence: clip(item?.evidence, 400) };
    }),
    validation: (Array.isArray(raw.validation) ? raw.validation : []).slice(0, 20).map((item) => ({ command: clip(item?.command, 300), result: item?.result, note: clip(item?.note, 200) || undefined })),
    regression: clip(raw.regression, 400) || null,
    noChange: clip(raw.noChange, 400) || null,
    decisions: texts(raw.decisions),
    risks: texts(raw.risks),
    remaining: texts(raw.remaining),
    nextActions: texts(raw.nextActions),
    category: raw.category ?? null,
    signature: clip(raw.signature, 120) || null,
  };
  if (!handoff.summary) throw new Error("The handoff needs a summary.");
  if (status === "completed") {
    for (const criterion of task.criteria) {
      const found = handoff.criteria.find((item) => item.id === criterion.id);
      if (found?.status !== "met" || !found.evidence) throw new Error(`${criterion.id} is not shown as met with evidence, so ${task.id} is not completed.`);
    }
    if (!handoff.validation.length || handoff.validation.some((item) => !item.command || item.result !== "pass")) throw new Error("A completed task lists the checks that ran, and each one passed.");
    if (task.type === "bugfix" && !handoff.regression) throw new Error("A completed bug fix names the regression test that failed before the fix in `regression`, or says there why a test is impractical.");
  } else if (!CATEGORIES.includes(handoff.category)) throw new Error(`A task that is ${status} needs a category: ${CATEGORIES.join(", ")}.`);
  return handoff;
}

function crossesLink(workspace, file) {
  const parts = file.replace(/\/$/, "").split("/");
  // A link that is itself the new file is stored as a link on POSIX; on Windows a junction looks like a directory.
  const last = process.platform === "win32" ? parts.length : parts.length - 1;
  for (let count = 1; count <= last; count += 1) {
    try {
      if (lstatSync(join(workspace, ...parts.slice(0, count))).isSymbolicLink()) return true;
    } catch {
      return false; // deleted: nothing to walk through
    }
  }
  return false;
}

// Saves uncommitted work of a stopped task under its own ref and leaves the workspace clean for the next one.
// Only ever done in a worktree DeliveryIQ owns, and only after the saved commit is proven to exist.
function park(root, state, task, workspace) {
  const marker = readMarker(workspace);
  if (!marker || canonical(marker.stateRoot) !== canonical(root)) return null;
  // Git on Windows walks through a junction, so saving and then resetting would delete files outside the worktree.
  const linked = dirtyFiles(workspace).find((file) => crossesLink(workspace, file));
  if (linked) throw new Error(`${linked} is reached through a link or junction, so the unfinished work of ${task.id} cannot be saved safely. Remove the link (not what it points to), then run this again. Nothing was changed.`);
  // Never reuse a name: an earlier attempt's saved work may exist only under it.
  let number = 1;
  while (git(workspace, ["rev-parse", "--verify", "--quiet", `refs/deliveryiq/parked/${state.planId}/${task.id}-${number}`], { allowFailure: true })) number += 1;
  const ref = `refs/deliveryiq/parked/${state.planId}/${task.id}-${number}`;
  git(workspace, ["add", "-A"]);
  // An exclude pathspec makes `git add` fail when the repository ignores that path, so state is taken out afterwards.
  git(workspace, ["rm", "-r", "--cached", "-q", "--ignore-unmatch", "--", ".claude/deliveryiq", ".claude/asterweave", ".claude/worktrees"]);
  const tree = git(workspace, ["write-tree"]);
  const identity = { GIT_AUTHOR_NAME: "DeliveryIQ", GIT_AUTHOR_EMAIL: "deliveryiq@localhost", GIT_COMMITTER_NAME: "DeliveryIQ", GIT_COMMITTER_EMAIL: "deliveryiq@localhost" };
  const commit = git(workspace, ["commit-tree", tree, "-p", "HEAD", "-m", `Unfinished work on ${task.id}`], { env: identity });
  git(workspace, ["update-ref", ref, commit, ""]); // "" = must not exist yet
  if (git(workspace, ["rev-parse", `${ref}^{tree}`]) !== tree) throw new Error(`Could not save the unfinished work of ${task.id}; the workspace was left as it is.`);
  git(workspace, ["read-tree", "--reset", "-u", "HEAD"]);
  return ref;
}

export function finishTask(root, taskId, raw) {
  const state = requirePlan(root);
  const task = taskOf(state, taskId);
  const { batch, unit } = (() => {
    for (const item of state.batches) {
      const found = item.units.find((candidate) => candidate.taskIds.includes(task.id));
      if (found) return { batch: item, unit: found };
    }
    throw new Error(`${task.id} has no assignment.`);
  })();
  if (unit.status !== "running" || !unit.remaining.includes(task.id)) throw new Error(`${task.id} is not being worked on (assignment ${unit.id} is ${unit.status}).`);
  const handoff = parseHandoff(redactDeep(raw).value, task);
  const { workspace } = unit;
  const branch = git(workspace, ["symbolic-ref", "--short", "-q", "HEAD"], { allowFailure: true });
  if (branch !== unit.branch) throw new Error(`${workspace} is on ${branch ?? "a detached HEAD"}, not on ${unit.branch}.`);
  const head = git(workspace, ["rev-parse", "HEAD"]);
  if (!isAncestor(workspace, unit.cursor, head)) throw new Error(`History before ${unit.cursor.slice(0, 12)} was rewritten; earlier tasks would lose their commits.`);
  // Commits come from Git, not from the agent's report.
  const commits = lines(git(workspace, ["rev-list", "--reverse", `${unit.cursor}..${head}`]));
  const changed = commits.length ? nul(git(workspace, ["diff", "--name-only", "-z", unit.cursor, head])) : [];
  const dirty = dirtyFiles(workspace);
  if (handoff.status === "completed") {
    if (dirty.length) throw new Error(`${task.id} left uncommitted files: ${dirty.slice(0, 5).join(", ")}. Commit them or remove them.`);
    if (!commits.length && !task.commits.length && !handoff.noChange) throw new Error(`${task.id} has no commit in ${workspace}. If the repository already satisfied it, say why in noChange.`);
  }
  const parked = handoff.status !== "completed" && dirty.length ? park(root, state, task, workspace) : null;
  if (handoff.status !== "completed" && dirty.length && !parked) throw new Error(`Commit the unfinished work of ${task.id} or remove it; DeliveryIQ does not move files in a checkout it does not own.`);

  const outside = task.paths.length ? changed.filter((file) => !matchesAny(asGlobs(task.paths), file) && !TEST_PATH.test(file)) : [];
  const result = update(root, (current) => {
    const record = taskOf(current, task.id);
    const target = unitOf(current, unit.id).unit;
    if (!target.remaining.includes(task.id)) throw new Error(`${task.id} was already recorded.`);
    record.commits = [...record.commits, ...commits];
    record.changedFiles = [...new Set([...record.changedFiles, ...changed])];
    record.attempts += 1; // charged when an attempt ends, so a task its agent never reached loses nothing
    record.totalAttempts = (record.totalAttempts ?? record.attempts - 1) + 1; // never reset, not even by `retry`
    let number = record.totalAttempts;
    while (existsSync(join(files(root).handoffs, `${task.id}-${number}.json`))) number += 1;
    const reference = `handoffs/${task.id}-${number}.json`;
    writeJsonAtomic(join(files(root).directory, reference), { ...handoff, commits, changedFiles: changed, parked, at: now() });
    record.handoff = reference;
    if (handoff.status === "completed") {
      Object.assign(record, { status: "completed", summary: handoff.summary, decisions: handoff.decisions, risks: handoff.risks, remaining: handoff.remaining, criteriaResults: handoff.criteria, validation: handoff.validation, regression: handoff.regression, noChange: handoff.noChange, completedAt: now() });
    } else {
      const previous = record.failures.at(-1);
      // The same failure again with nothing new committed: another identical attempt would waste a context.
      const stalled = handoff.status !== "partial" && previous && handoff.signature && previous.signature === handoff.signature && !commits.length;
      const exhausted = record.attempts >= current.settings.maxTaskAttempts;
      const final = FINAL_CATEGORIES.includes(handoff.category) || stalled || exhausted;
      record.failures = [...record.failures, { status: handoff.status, category: handoff.category, signature: handoff.signature, summary: handoff.summary, nextActions: handoff.nextActions, parked, at: now() }].slice(-5);
      record.status = final ? "blocked" : "retry";
      if (final) record.reason = `${handoff.category}: ${handoff.summary}${stalled ? " (same failure twice without progress)" : exhausted ? ` (${record.attempts} attempts used)` : ""}`;
    }
    target.cursor = head;
    Object.assign(target, { interrupted: false, inProgress: null, resumeFrom: null });
    target.remaining = target.remaining.filter((id) => id !== task.id);
    // What builds on a task that did not complete waits for the next context.
    for (let count = -1; count !== target.remaining.length;) {
      count = target.remaining.length;
      target.remaining = target.remaining.filter((id, _, all) => taskOf(current, id).dependsOn.every((dep) => taskOf(current, dep).status === "completed" || all.includes(dep)));
    }
    if (!target.remaining.length) settle(current, target);
    return {
      result: { task: task.id, status: record.status, commits: commits.map((sha) => sha.slice(0, 12)), ...(outside.length ? { outsideLikelyFiles: outside.slice(0, 10) } : {}), ...(parked ? { savedUncommittedWork: parked } : {}), next: target.remaining.length ? `continue with ${target.remaining.join(", ")}` : "assignment finished: end this context" },
      events: [{ type: "task.finished", task: task.id, unit: unit.id, outcome: record.status, category: handoff.category, signature: handoff.signature, commits: commits.length }, ...(target.remaining.length ? [] : [{ type: "unit.finished", unit: unit.id, status: target.status }])],
    };
  });
  guardParallel(root);
  updateWorkspace(root, workspace, { status: "active" });
  return result;
}

function settle(state, unit) {
  const members = unit.taskIds.map((id) => taskOf(state, id));
  unit.remaining = [];
  unit.finishedAt = now();
  if (members.some((task) => alive(state, task))) unit.status = "pending";
  else if (members.some((task) => task.status === "completed")) unit.status = unit.place === "slot" ? "finished" : "integrated";
  else unit.status = "blocked";
}

/** The agent ended without recording everything (crash, rate limit, closed session). Nothing is discarded. */
export function release(root, unitId, { reason = "interrupted" } = {}) {
  // Git may be slow and the state lock is short, so everything Git does happens before taking it.
  const before = requirePlan(root);
  const { unit: seen } = unitOf(before, unitId);
  if (seen.status !== "running") throw new Error(`${unitId} is ${seen.status}, not running.`);
  const { workspace, cursor } = seen;
  const present = existsSync(workspace);
  const head = present ? git(workspace, ["rev-parse", "HEAD"]) : cursor;
  const moved = head !== cursor && isAncestor(workspace, cursor, head);
  const commits = moved ? lines(git(workspace, ["rev-list", "--reverse", `${cursor}..${head}`])) : [];
  const changed = moved ? nul(git(workspace, ["diff", "--name-only", "-z", cursor, head])) : [];
  // An interruption is not a failed attempt, but a context that keeps ending without a result must stop too.
  const interruptions = (seen.interruptions ?? 0) + 1;
  const giveUp = interruptions > before.settings.maxTaskAttempts;
  // Nobody will continue given-up work in place, so it is saved and the workspace becomes usable again.
  const saved = giveUp && present && dirtyFiles(workspace).length ? park(root, before, taskOf(before, seen.remaining[0]), workspace) : null;
  const result = update(root, (state) => {
    const { unit } = unitOf(state, unitId);
    if (unit.status !== "running" || unit.cursor !== cursor || unit.startedAt !== seen.startedAt) throw new Error(`${unitId} changed meanwhile; ask \`next\` again.${saved ? ` Its uncommitted work is saved as ${saved}.` : ""}`);
    const unfinished = [...unit.remaining];
    // Tasks are worked in order, so what the agent committed without recording belongs to the first open one.
    const current = taskOf(state, unfinished[0]);
    unit.resumeFrom ??= cursor;
    current.commits = [...current.commits, ...commits];
    current.changedFiles = [...new Set([...current.changedFiles, ...changed])];
    if (moved) unit.cursor = head;
    unit.interruptions = interruptions;
    for (const id of unfinished) {
      const task = taskOf(state, id);
      if (giveUp) Object.assign(task, { status: "blocked", reason: `${unit.interruptions} contexts ended without a result` });
    }
    if (saved) current.parked = saved;
    unit.interrupted = !giveUp && present;
    unit.inProgress = unit.interrupted ? current.id : null;
    settle(state, unit);
    return { result: { assignment: unitId, status: unit.status, unfinished, ...(saved ? { savedUncommittedWork: saved } : {}) }, events: [{ type: "unit.released", unit: unitId, reason: clip(reason, 200), unfinished }] };
  });
  guardParallel(root);
  return result;
}

/** Merges a finished extra worktree into the batch branch. Commits keep their ids, so traceability holds. */
export function integrate(root, unitId) {
  const state = requirePlan(root);
  const { batch, unit } = unitOf(state, unitId);
  if (unit.status === "integrated") return { assignment: unitId, status: "integrated" };
  if (!["finished", "conflict"].includes(unit.status)) throw new Error(`${unitId} is ${unit.status}; only finished work is integrated.`);
  if (batch.units.some((other) => other.status === "running" && other.place === "batch")) throw new Error("An agent is working in the batch workspace; integrate after it ends.");
  if (heldBy(batch)) throw new Error(`${heldBy(batch).id} was interrupted in the batch workspace; resume it before integrating.`);
  requireCommitGrant(root);
  for (const path of [batch.workspace, unit.workspace]) if (dirtyFiles(path).length) throw new Error(`${path} has uncommitted changes.`);
  const merged = git(batch.workspace, ["merge", "--no-edit", "-m", `Integrate ${unit.taskIds.join(", ")}`, unit.branch], { allowFailure: true });
  if (merged === null) {
    const conflicts = lines(git(batch.workspace, ["diff", "--name-only", "--diff-filter=U"], { allowFailure: true }));
    git(batch.workspace, ["merge", "--abort"], { allowFailure: true });
    if (!conflicts.length) throw new Error(`git merge of ${unit.branch} failed without a conflict (a hook or the repository's configuration may have refused it). Nothing was changed.`);
    return update(root, (current) => {
      const target = unitOf(current, unitId).unit;
      Object.assign(target, { status: "conflict", conflicts: conflicts.slice(0, 30) });
      return { result: { assignment: unitId, status: "conflict", files: target.conflicts }, events: [{ type: "unit.conflict", unit: unitId, files: conflicts.length }] };
    });
  }
  updateWorkspace(root, unit.workspace, { status: "integrated", integratedInto: batch.branch, sizeBytes: measure(unit.workspace, { budgetMs: 20_000 }).bytes });
  const left = update(root, (current) => {
    unitOf(current, unitId).unit.status = "integrated";
    delete unitOf(current, unitId).unit.conflicts;
    return { result: batchOf(current, batch.id).units.filter((other) => ["pending", "running", "finished", "conflict"].includes(other.status)).length, events: [{ type: "unit.integrated", unit: unitId }] };
  });
  // An idle worktree is kept only while another assignment of this batch could still use it.
  const cleanup = left ? null : sweep(root, { only: (entry) => entry.role === "parallel" && entry.planId === state.planId });
  return { assignment: unitId, status: "integrated", ...(cleanup ? { removedWorktrees: cleanup.removed.length, keptWorktrees: cleanup.kept } : {}) };
}

export function deferTask(root, taskId, reason) {
  if (!clip(reason, 400)) throw new Error("--reason is required: a task is never left out silently.");
  const find = (state) => {
    const task = taskOf(state, taskId);
    if (!open(task) && task.status !== "blocked") throw new Error(`${task.id} is ${task.status}.`);
    const unit = state.batches.flatMap((batch) => batch.units).find((item) => item.taskIds.includes(task.id));
    if (unit.status === "running") throw new Error(`${unit.id} is running.`);
    return { task, unit, inProgress: Boolean(unit.interrupted && unit.inProgress === task.id) };
  };
  // As in `release`: the slow part first, outside the lock.
  const before = requirePlan(root);
  const seen = find(before);
  let saved = null;
  if (seen.inProgress && existsSync(seen.unit.workspace) && dirtyFiles(seen.unit.workspace).length) {
    saved = park(root, before, seen.task, seen.unit.workspace);
    if (!saved) throw new Error(`${seen.unit.workspace} holds uncommitted work of ${seen.task.id}. Commit or remove it first; DeliveryIQ does not move files in a checkout it does not own.`);
  }
  return update(root, (state) => {
    const { task, unit, inProgress } = find(state);
    if (saved) task.parked = saved;
    if (inProgress) Object.assign(unit, { interrupted: false, inProgress: null, resumeFrom: null });
    Object.assign(task, { status: "deferred", reason: clip(reason, 400) });
    if (unit.status === "pending") settle(state, unit);
    return { result: { task: task.id, status: "deferred", ...(saved ? { savedUncommittedWork: saved } : {}) }, events: [{ type: "task.deferred", task: task.id }] };
  });
}

/** Reopens a blocked or deferred task once what stopped it has changed. */
export function retryTask(root, taskId, reason) {
  if (!clip(reason, 400)) throw new Error("--reason is required: say what changed since the last attempt.");
  return update(root, (state) => {
    const task = taskOf(state, taskId);
    if (!["blocked", "deferred"].includes(task.status)) throw new Error(`${task.id} is ${task.status}.`);
    const batch = state.batches.find((item) => item.taskIds.includes(task.id));
    if (settled(batch)) throw new Error(`${batch.id} was already delivered; plan ${task.id} as new work.`);
    const unit = batch.units.find((item) => item.taskIds.includes(task.id));
    if (unit.status === "running") throw new Error(`${unit.id} is running.`);
    // A retry renews the attempt budget, so it is itself bounded; lifetime attempts stay on record.
    const limit = state.settings.maxTaskRetries ?? DEFAULT_SETTINGS.maxTaskRetries;
    const retries = task.retries ?? 0;
    if (task.status === "blocked" && retries >= limit) {
      throw new Error(`${task.id} was already retried ${retries} time(s) (limit ${limit}; ${task.totalAttempts ?? task.attempts} attempts in total). Replan it as new work with a different approach, or defer it.`);
    }
    if (unit.status === "integrated") Object.assign(unit, { place: null, workspace: null, branch: null, interrupted: false });
    Object.assign(task, { status: "pending", attempts: 0, totalAttempts: task.totalAttempts ?? task.attempts, retries: task.status === "blocked" ? retries + 1 : retries, reason: null, partialDecision: null, decisions: [...(task.decisions ?? []), clip(reason, 400)] });
    unit.status = "pending";
    unit.interruptions = 0;
    if (batch.status !== "active") batch.status = "pending"; // `start` reopens it, one batch at a time
    return { result: { task: task.id, status: "pending", batch: batch.id, batchStatus: batch.status }, events: [{ type: "task.reopened", task: task.id }] };
  }, { reopen: true });
}

export function resolvePartial(root, taskId, { keep = null, reverted = false }) {
  const state = requirePlan(root);
  const task = taskOf(state, taskId);
  const batch = state.batches.find((item) => item.taskIds.includes(task.id));
  if (!task.commits.length) throw new Error(`${task.id} left no commits.`);
  if (!reverted && !clip(keep, 400)) throw new Error("Pass --reverted, or --keep <reason>.");
  if (reverted) {
    const log = git(batch.workspace, ["log", "--format=%B", `${batch.baseSha}..HEAD`]);
    const missing = task.commits.filter((sha) => !log.includes(`This reverts commit ${sha}`));
    if (missing.length) throw new Error(`Not reverted yet: ${missing.map((sha) => sha.slice(0, 12)).join(", ")} (use git revert so the message names the commit).`);
  }
  return update(root, (current) => {
    taskOf(current, taskId).partialDecision = reverted ? "reverted" : `kept: ${clip(keep, 400)}`;
    return { result: { task: task.id, decision: reverted ? "reverted" : "kept" }, events: [{ type: "task.partial-resolved", task: task.id }] };
  });
}

export function abortPlan(root, reason) {
  if (!clip(reason, 400)) throw new Error("--reason is required.");
  const result = update(root, (state) => {
    state.status = "aborted";
    state.reason = clip(reason, 400);
    return { result: { planId: state.planId, status: "aborted", kept: state.batches.filter((batch) => batch.branch).map(({ branch, workspace }) => ({ branch, workspace })) }, events: [{ type: "plan.aborted" }] };
  });
  // The work may still matter, so worktrees and branches stay until the user decides.
  for (const { workspace } of result.kept) if (existsSync(workspace) && loadWorkspaces(root).some((entry) => canonical(entry.path) === canonical(workspace) && entry.status === "active")) updateWorkspace(root, workspace, { status: "abandoned" });
  return result;
}

// ---------------------------------------------------------------------------------------------
// Review, pull request text, metrics

/** Who reviews what, once, over the integrated batch. Partitions only when the diff is too large for one reader. */
export function reviewPlan(root, batchId) {
  const state = requirePlan(root);
  const batch = batchOf(state, batchId);
  if (!batch.workspace) throw new Error(`${batch.id} has not started.`);
  // One review over the integrated batch: a review before the last integrate reviews a head that will change.
  const pending = batch.units.filter((unit) => !["integrated", "blocked"].includes(unit.status));
  if (pending.length) throw new Error(`${batch.id} still has assignments to integrate (${pending.map((unit) => unit.id).join(", ")}); review once after the last integrate.`);
  const head = git(batch.workspace, ["rev-parse", "HEAD"]);
  const stats = lines(git(batch.workspace, ["diff", "--numstat", "--no-renames", batch.baseSha, head])).map((line) => line.split("\t")).map(([added, removed, path]) => ({ path, changed: (Number(added) || 0) + (Number(removed) || 0), generated: GENERATED.test(path) }));
  const tasks = tasksOf(state, batch).filter((task) => task.commits.length);
  const reviewed = stats.filter((file) => !file.generated);
  const total = reviewed.reduce((sum, file) => sum + file.changed, 0);
  const areas = new Map();
  for (const file of reviewed) {
    const owner = tasks.find((task) => task.changedFiles.includes(file.path));
    const area = owner?.domain ?? owner?.id ?? "integration";
    areas.set(area, [...(areas.get(area) ?? []), file]);
  }
  const highPaths = loadConfig(root).autonomy?.highRiskPaths ?? [];
  const routed = routeTask({ task: tasks.map((task) => task.title).join("\n"), paths: reviewed.map((file) => file.path), highRiskPaths: highPaths });
  const security = tasks.some((task) => task.security) || routed.capabilities.some((item) => item.capability === "security-review");
  const passes = [];
  if (total > state.settings.reviewPartitionLines && areas.size > 1) {
    for (const [area, group] of areas) passes.push({ pass: "code", area, files: group.map((file) => file.path), lines: group.reduce((sum, file) => sum + file.changed, 0) });
    passes.push({ pass: "integration", area: "whole batch", focus: "contracts between tasks, shared state, migrations, ordering, and anything one area's reviewer cannot see" });
  } else passes.push({ pass: "code", area: "whole batch", focus: tasks.length > 1 ? "each task's criteria, then how the tasks interact" : "the task's criteria" });
  if (security) passes.push({ pass: "security", area: "whole batch", tasks: tasks.filter((task) => task.security).map((task) => task.id) });
  return { batch: batch.id, workspace: batch.workspace, range: `${batch.baseSha}..${head}`, changedLines: total, files: reviewed.length, generatedFiles: stats.length - reviewed.length, passes, handoffs: files(root).handoffs };
}

const bullets = (items, empty) => (items.length ? items.map((item) => `- ${item}`).join("\n") : empty);

/**
 * Which work items this delivery closes. A sub-issue closes only when its task completed; the parent closes only
 * when nothing of its hierarchy is left open (every task completed, nothing blocked, deferred or outside scope).
 */
export function closingRefs(state) {
  if (!state.parent) return { closes: [], refs: [], parentCloses: false };
  const closes = state.tasks.filter((task) => task.status === "completed" && task.source && task.closes && task.source !== state.parent.ref).map((task) => task.source);
  const openWork = state.tasks.some((task) => task.status !== "completed") || state.outOfScope.length > 0 || state.parent.notIncluded.some((item) => item.status === "blocked");
  const refs = state.tasks.filter((task) => task.status !== "completed" && task.source).map((task) => task.source);
  return { closes: [...new Set([...closes, ...(openWork ? [] : [state.parent.ref])])], refs: [...new Set(refs)], parentCloses: !openWork };
}

function issueSection(state, tasks) {
  if (!state.parent) return [];
  const { closes, refs, parentCloses } = closingRefs(state);
  const row = (task) => `| ${task.source ?? task.id} | ${task.title.replace(/\|/g, "\\|")} | ${task.status} | ${task.criteria.map((criterion) => criterion.id).join(", ")} |`;
  return [
    "## Issues", "",
    // Azure Boards links and transitions `AB#` items from "Fixes"; GitHub closes issues from "Closes".
    ...closes.map((ref) => `${ref.startsWith("AB#") ? "Fixes" : "Closes"} ${ref}`),
    ...(parentCloses ? [] : [`Part of ${state.parent.ref}`]),
    ...refs.map((ref) => `Refs ${ref}`), "",
    "| Issue | Title | Status | Criteria |", "| --- | --- | --- | --- |",
    ...tasks.map(row),
    ...state.parent.alreadyCompleted.map((item) => `| ${item.ref} | ${item.title.replace(/\|/g, "\\|")} | completed before this delivery | |`),
    ...state.parent.notIncluded.map((item) => `| ${item.ref} | ${item.title.replace(/\|/g, "\\|")} | not included: ${item.reason ?? item.status} | |`),
    "",
  ];
}

export function prBody(root, batchId) {
  const state = requirePlan(root);
  const batch = batchOf(state, batchId);
  const tasks = tasksOf(state, batch);
  const done = tasks.filter((task) => task.status === "completed");
  const rest = tasks.filter((task) => task.status !== "completed");
  // Only results recorded for this batch's contract, not those of an earlier delivery.
  const contractId = loadContract(root)?.contractId;
  const gate = Object.entries(loadRegistry(root).results).map(([id, runs]) => ({ id, run: runs.at(-1) })).filter((item) => item.run?.contractId && item.run.contractId === contractId);
  const sha = (value) => value.slice(0, 10);
  const extra = batch.branch ? unattributed(root, state, batch) : [];
  return [
    "## Objective", "", state.goal ?? batch.title, "",
    ...issueSection(state, tasks),
    ...(batch.concerns?.length ? ["## Scope concerns", "", bullets(batch.concerns, ""), ""] : []),
    "## Tasks", "",
    "| Task | Change | Commits |", "| --- | --- | --- |",
    ...done.map((task) => `| ${task.id} ${task.title.replace(/\|/g, "\\|")} | ${(task.summary ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ")} | ${task.commits.map(sha).join(", ") || `none: ${task.noChange}`} |`),
    ...(extra.length ? ["", "Batch-wide commits (fixes, documentation, reverts):", "", ...extra.map((item) => `- ${item}`)] : []), "",
    "## Acceptance criteria", "",
    ...done.flatMap((task) => task.criteria.map((criterion) => `- [x] **${criterion.id}** ${criterion.text} (${task.criteriaResults?.find((item) => item.id === criterion.id)?.evidence ?? "see checks"})`)), "",
    "## Decisions", "", bullets(done.flatMap((task) => (task.decisions ?? []).map((item) => `${task.id}: ${item}`)), "None beyond the plan."), "",
    "## Validation", "", bullets(gate.map(({ id, run }) => `\`${run.command ?? id}\`: ${run.status}${run.revision?.head ? ` at ${sha(run.revision.head)}` : ""}`), "Fill in from the verification gate before submitting."), "",
    "## Security", "", bullets(done.filter((task) => task.security).map((task) => `${task.id} touches a security-relevant area: ${task.riskReasons.join(", ") || "see diff"}`), "No security-relevant area was identified."), "",
    "## Database and deployment", "", bullets(done.filter((task) => task.deployTarget || task.breaking || task.rollback === "hard").map((task) => `${task.id}: ${[task.breaking ? "breaking change" : null, task.rollback === "hard" ? "hard to roll back" : null, task.deployTarget ? `deploys to ${task.deployTarget}` : null].filter(Boolean).join(", ")}`), "No special deployment step was recorded."), "",
    "## Known limitations", "", bullets(done.flatMap((task) => [...(task.risks ?? []), ...(task.remaining ?? [])].map((item) => `${task.id}: ${item}`)), "None recorded."), "",
    "## Not included", "", bullets([...rest.map((task) => `${task.id} ${task.title}: ${task.status}${task.reason ? `, ${task.reason}` : ""}${task.partialDecision ? ` (partial commits ${task.partialDecision})` : ""}`), ...state.outOfScope.map((item) => `${item.id} ${item.title}: outside the requested scope`)], "Every task of this batch is included."), "",
    "## Rollback", "", done.length > 1 ? "Revert the merge to undo the batch, or one task's commits from the table above, newest first. Dependent tasks must be reverted before what they build on." : "Revert the merge.",
    ...(batch.base !== state.base ? ["", `Builds on \`${batch.base}\`, which has not landed yet: merge that pull request first.`] : []),
  ].join("\n");
}

const seconds = (from, to) => (from && to ? Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000)) : null);

function readEvents(file) {
  if (!existsSync(file)) return [];
  return lines(readFileSync(file, "utf8")).map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  }).filter(Boolean);
}

export function metrics(root, { home = homedir() } = {}) {
  const state = requirePlan(root);
  const events = readEvents(files(root).events);
  const first = (type) => events.find((item) => item.type === type)?.at ?? null;
  const last = (...types) => events.filter((item) => types.includes(item.type)).at(-1)?.at ?? null;
  const started = events.filter((item) => item.type === "unit.started");
  // Node times cover the latest graph run only: the graph keeps one ledger per run.
  const nodes = {};
  for (const item of readEvents(join(paths(root).dir, "events.jsonl"))) {
    if (item.type === "node.entered") nodes[item.node] = { ...(nodes[item.node] ?? { seconds: 0 }), since: item.at };
    else if (item.node && nodes[item.node]?.since && ["node.completed", "node.stable-failure"].includes(item.type)) nodes[item.node] = { seconds: nodes[item.node].seconds + seconds(nodes[item.node].since, item.at) };
  }
  const runs = Object.values(loadRegistry(root).results).flat().filter((run) => run.startedAt >= state.createdAt);
  const keys = runs.map((run) => `${run.id}|${run.phase}|${run.revision?.fingerprint}`);
  const completed = state.tasks.filter((task) => task.status === "completed").length;
  const tokens = sessionUsage({ root, sessions: state.sessions, since: state.createdAt, hardLimit: state.settings.hardContextTokens, home });
  const total = seconds(state.createdAt, last("batch.delivered", "unit.finished", "unit.integrated") ?? state.updatedAt);
  return {
    measured: {
      durationSeconds: { total, planning: seconds(state.createdAt, first("batch.started")), implementation: seconds(first("unit.started"), last("unit.finished", "unit.integrated")), byGraphNode: Object.fromEntries(Object.entries(nodes).map(([name, value]) => [name, value.seconds])), perCompletedTask: completed && total !== null ? Math.round(total / completed) : null },
      agents: { started: started.filter((item) => item.execution === "agent").length, inline: started.filter((item) => item.execution === "inline").length, inExtraWorktrees: started.filter((item) => item.place === "slot").length },
      tasks: { completed, blocked: state.tasks.filter((task) => task.status === "blocked").length, deferred: state.tasks.filter((task) => task.status === "deferred").length, retries: state.tasks.reduce((sum, task) => sum + task.failures.length, 0) },
      interruptions: events.filter((item) => item.type === "unit.released").length,
      pullRequests: state.batches.filter((batch) => batch.pr).length,
      checks: { runs: runs.length, repeatedOnUnchangedCode: keys.length - new Set(keys).size },
      worktreeBytes: loadWorkspaces(root).filter((entry) => entry.planId === state.planId && entry.role !== "checkout").map(({ path, role, status, sizeBytes }) => ({ path, role, status, sizeBytes: sizeBytes ?? null })),
      tokens: tokens.measured ? { ...tokens, perCompletedTask: completed ? Math.round((tokens.total.input + tokens.total.cacheWrite + tokens.total.output) / completed) : null } : null,
    },
    estimated: { sourceTokensByAssignment: Object.fromEntries(state.batches.flatMap((batch) => batch.units.map((unit) => [unit.id, unit.estimatedTokens]))), basis: "file sizes divided by 4" },
    unavailable: [...(tokens.measured ? [] : [`tokens: ${tokens.reason}`]), "CI duration: read it from the provider"],
  };
}

// ---------------------------------------------------------------------------------------------
// CLI

function parse(argv) {
  const positional = [];
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    if (!argv[index].startsWith("--")) positional.push(argv[index]);
    else if (argv[index + 1] === undefined || argv[index + 1].startsWith("--")) options[argv[index].slice(2)] = true;
    else options[argv[index].slice(2)] = argv[++index];
  }
  return { positional, options };
}

const USAGE = `Usage (all accept --root <checkout that owns the delivery>):
  tree --file <issue-tree.json|->        normalize a parent issue hierarchy into a parent-mode plan skeleton
  plan --file <tasks.json|-> [--mode adaptive|batch|single|hotfix|parent] [--scope <domain>] [--base <branch>] [--branch <name>] [--force]
  next                                   what to do now
  start <batch>                          branch, workspace and contract file for one batch
  claim <assignment>                     reserve it and write its brief
  finish <task> --file <handoff.json|->  record a result (run by the agent)
  release <assignment> [--reason]        its agent ended early; keeps all work
  integrate <assignment>                 merge an extra worktree into the batch branch
  defer <task> --reason | retry <task> --reason | partial <task> (--reverted | --keep <reason>)
  review-plan <batch> | pr-body <batch>
  delivered <batch> --pr <url> [--head <sha>] [--replace] | landed <batch> [--merged <sha>] [--into <branch>]
  status | metrics | abort --reason`;

export function runCli(argv = process.argv.slice(2), cwd = process.cwd()) {
  const { positional: [command, target], options } = parse(argv);
  const flag = (name) => (typeof options[name] === "string" ? options[name] : null);
  const root = flag("root") ? resolve(flag("root")) : findRoot(cwd);
  const file = () => {
    if (!flag("file")) throw new Error("--file <path> or --file - is required.");
    return JSON.parse(readFileSync(flag("file") === "-" ? 0 : resolve(cwd, flag("file")), "utf8"));
  };
  const actions = {
    tree: () => {
      const tree = normalizeTree(file());
      return { tree: { ...tree, items: tree.items.map(({ description, ...item }) => item) }, plan: parentPlan(tree) };
    },
    plan: () => createPlan(root, file(), { mode: flag("mode"), scope: flag("scope"), base: flag("base"), branch: flag("branch"), force: options.force === true }),
    next: () => nextStep(root),
    start: () => startBatch(root, target),
    claim: () => claim(root, target),
    finish: () => finishTask(root, target, file()),
    release: () => release(root, target, { reason: flag("reason") ?? undefined }),
    integrate: () => integrate(root, target),
    defer: () => deferTask(root, target, flag("reason")),
    retry: () => retryTask(root, target, flag("reason")),
    partial: () => resolvePartial(root, target, { keep: flag("keep"), reverted: options.reverted === true }),
    "review-plan": () => reviewPlan(root, target),
    "pr-body": () => prBody(root, target),
    delivered: () => markDelivered(root, target, { pr: flag("pr"), head: flag("head"), replace: options.replace === true }),
    landed: () => markLanded(root, target, { merged: flag("merged"), into: flag("into") }),
    status: () => planStatus(root),
    metrics: () => metrics(root),
    abort: () => abortPlan(root, flag("reason")),
  };
  if (!Object.hasOwn(actions, command ?? "")) {
    console.error(USAGE);
    return 2;
  }
  const result = actions[command]();
  console.log(typeof result === "string" ? result : JSON.stringify(result, null, 2));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = runCli();
  } catch (error) {
    console.error(`DeliveryIQ batch error: ${error.message}`);
    process.exitCode = 1;
  }
}
