// Adaptive batch planner. Pure functions: the same tasks and settings always give the same plan.
//
// Two separate questions are answered here:
//   1. Which tasks share one branch, one review, one gate and one pull request? (batches)
//   2. Which tasks share one agent context inside a batch? (units)
// The aim is the minimum *necessary* number of pull requests: compatible work is merged, and a split needs a
// stated reason (hotfix, hard rollback, high risk beside unrelated work, deploy target, review size).

import { prefixesOverlap } from "./glob-match.mjs";
import { WORK_ITEM_REF } from "./issue-tree.mjs";

// `parent`: one parent issue and its sub-issues are one delivery unit, so exactly one pull request. What would
// split the work in another mode is recorded as a concern for the reviewer and the user, never as a split.
export const MODES = ["adaptive", "batch", "single", "hotfix", "parent"];
export const EFFORT = { small: 1, medium: 3, large: 8 };
export const DEFAULT_SETTINGS = Object.freeze({
  mode: "adaptive",
  workspace: "worktree", // "worktree": one per batch | "checkout": work in the current checkout
  maxParallel: 2, // agents working at the same time, the first one included
  maxTaskAttempts: 3,
  maxTaskRetries: 2, // `retry` grants a fresh attempt budget at most this often; lifetime attempts are kept
  reviewBudget: 24, // effort points one pull request may hold before it is split
  unitBudget: 4, // effort points of small tasks one agent context may hold
  softContextTokens: 80_000, // an agent hands off at about this size; units are not packed beyond it
  hardContextTokens: 160_000, // an assignment estimated above this should be split; metrics flag agents that exceeded it
  reviewPartitionLines: 1500, // changed lines above which the review is partitioned
});
// The task contract stores at most 50 criteria and 50 globs; a batch that exceeded them would lose some silently.
export const CONTRACT_CAPACITY = 50;

const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,29}$/;
const text = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const list = (value, max = 300) => (Array.isArray(value) ? value : []).map((item) => text(item, max)).filter(Boolean);
const fixedPart = (glob) => glob.toLowerCase().replace(/[^/]*[*?[{].*$/, "");
// One path at or above the other counts as overlap, whatever its case: a wrong "disjoint" costs far more.
const overlap = (a, b) => a.some((left) => b.some((right) => prefixesOverlap(fixedPart(left), fixedPart(right))));
/** A path without wildcards may name a file or a directory, so it stands for both. */
export const asGlobs = (paths) => paths.flatMap((path) => (/[*?[{]/.test(path) ? [path] : [path, `${path}/**`]));

/** Validates tasks from the orchestrator. `classify` supplies risk; `estimate` supplies context tokens for globs. */
export function normalizeTasks(input, { classify, estimate = () => null } = {}) {
  if (!Array.isArray(input) || !input.length) throw new Error("tasks must be a non-empty array.");
  const seen = new Set();
  const tasks = input.map((raw) => {
    const id = text(raw?.id, 40).replace(/^#/, "");
    if (!TASK_ID.test(id)) throw new Error(`Task id "${raw?.id ?? ""}" must be 1-30 letters, digits, dots, dashes or underscores.`);
    if (seen.has(id.toLowerCase())) throw new Error(`Duplicate task id ${id}.`);
    seen.add(id.toLowerCase());
    const title = text(raw.title, 160);
    if (!title) throw new Error(`Task ${id} needs a title.`);
    const criteria = (Array.isArray(raw.criteria) ? raw.criteria : []).map((item, index) => {
      const value = typeof item === "string" ? { text: item } : item ?? {};
      return { id: `${id}.AC${index + 1}`, text: text(value.text, 600), checks: list(value.checks, 80) };
    });
    if (!criteria.length || criteria.some((item) => !item.text)) throw new Error(`Task ${id} needs at least one acceptance criterion, each with text.`);
    if (criteria.length > CONTRACT_CAPACITY) throw new Error(`Task ${id} has ${criteria.length} criteria; split it (a contract holds ${CONTRACT_CAPACITY}).`);
    const paths = list(raw.paths).map((path) => path.replace(/\\/g, "/").replace(/^(?:\.?\/)+/, "").replace(/\/+$/, "")).map((path) => (["", "."].includes(path) ? "**" : path));
    if (paths.length > CONTRACT_CAPACITY) throw new Error(`Task ${id} lists ${paths.length} paths; use globs (at most ${CONTRACT_CAPACITY}).`);
    const effort = raw.effort ?? "medium";
    if (!Object.hasOwn(EFFORT, effort)) throw new Error(`Task ${id}: effort must be ${Object.keys(EFFORT).join(", ")}.`);
    if (raw.rollback !== undefined && !["easy", "hard"].includes(raw.rollback)) throw new Error(`Task ${id}: rollback must be easy or hard.`);
    const description = text(raw.description, 2000);
    const risk = classify({ task: `${title}\n${description}`, paths });
    return {
      id, title, description, criteria, paths, effort,
      type: ["feature", "bugfix", "chore", "docs", "refactor"].includes(raw.type) ? raw.type : "feature",
      domain: text(raw.domain, 60).toLowerCase() || null,
      dependsOn: list(raw.dependsOn, 40).map((value) => value.replace(/^#/, "")),
      relatedTo: list(raw.relatedTo, 40).map((value) => value.replace(/^#/, "")),
      deployTarget: text(raw.deployTarget, 60) || null,
      rollback: raw.rollback === "hard" || raw.breaking === true ? "hard" : "easy",
      breaking: raw.breaking === true,
      urgent: raw.urgent === true,
      isolate: text(raw.isolate, 200) || null, // a reason, so isolation is never unexplained
      hints: list(raw.hints).slice(0, 12),
      constraints: list(raw.constraints, 400).slice(0, 12),
      decisions: list(raw.decisions, 400).slice(0, 12),
      checks: list(raw.checks, 200).slice(0, 12),
      // Traceability to the work item, e.g. "#171", "owner/repo#171" or "AB#171"; `closes: false` keeps it open after merge.
      source: WORK_ITEM_REF.test(text(raw.source, 160)) ? text(raw.source, 160) : null,
      closes: raw.closes !== false,
      partOf: list(raw.partOf, 160).slice(0, 6),
      risk: risk.tier,
      riskReasons: risk.reasons,
      security: risk.security === true,
      estimatedTokens: paths.length ? estimate(paths) : null,
    };
  });
  const ids = new Map(tasks.map((task) => [task.id.toLowerCase(), task.id]));
  for (const task of tasks) {
    for (const key of ["dependsOn", "relatedTo"]) {
      task[key] = [...new Set(task[key].map((value) => {
        const known = ids.get(value.toLowerCase());
        if (!known) throw new Error(`Task ${task.id}: ${key} names unknown task ${value}.`);
        if (known === task.id) throw new Error(`Task ${task.id}: ${key} names itself.`);
        return known;
      }))];
    }
  }
  topological(tasks); // rejects a dependency cycle
  return tasks;
}

/** Dependency order, stable: among ready tasks the lowest rank wins, then input order. */
export function topological(items, { rank = () => 0 } = {}) {
  const remaining = new Map(items.map((item, index) => [item.id, { item, index }]));
  const ordered = [];
  while (remaining.size) {
    const ready = [...remaining.values()].filter(({ item }) => !item.dependsOn.some((id) => remaining.has(id)));
    if (!ready.length) throw new Error(`Dependency cycle among: ${[...remaining.keys()].join(", ")}.`);
    ready.sort((a, b) => rank(a.item) - rank(b.item) || a.index - b.index);
    ordered.push(ready[0].item);
    remaining.delete(ready[0].item.id);
  }
  return ordered;
}

function groupsOf(tasks, related) {
  const parent = new Map(tasks.map((task) => [task.id, task.id]));
  const find = (id) => (parent.get(id) === id ? id : find(parent.get(id)));
  tasks.forEach((a, index) => {
    for (const b of tasks.slice(index + 1)) if (related(a, b)) parent.set(find(b.id), find(a.id));
  });
  const groups = new Map();
  for (const task of tasks) groups.set(find(task.id), [...(groups.get(find(task.id)) ?? []), task]);
  return [...groups.values()];
}

const depends = (a, b) => a.dependsOn.includes(b.id) || b.dependsOn.includes(a.id);
const effortOf = (tasks) => tasks.reduce((sum, task) => sum + EFFORT[task.effort], 0);
const fits = (tasks, settings) => effortOf(tasks) <= settings.reviewBudget
  && tasks.reduce((sum, task) => sum + task.criteria.length, 0) <= CONTRACT_CAPACITY
  && new Set(tasks.flatMap((task) => task.paths)).size <= CONTRACT_CAPACITY;
const tierOf = (tasks) => ["high", "medium", "low"].find((tier) => tasks.some((task) => task.risk === tier));

function partition(tasks, settings) {
  if (settings.mode === "single") return tasks.map((task) => ({ tasks: [task], reasons: ["single mode: one task per pull request"] }));
  if (settings.mode === "hotfix") return groupsOf(tasks, (a, b) => depends(a, b)).map((group) => ({ tasks: group, reasons: ["hotfix mode: one urgent fix with what it needs, nothing beside it"], urgent: true }));
  if (settings.mode === "parent") return [{ tasks, reasons: ["parent mode: the parent issue and its sub-issues are one pull request"], concerns: parentConcerns(tasks) }];

  const result = [];
  let rest = tasks;
  const take = (selected, reasons, extra = {}) => {
    if (!selected.length) return;
    result.push({ tasks: selected, reasons, ...extra });
    rest = rest.filter((task) => !selected.includes(task));
  };
  // Everything an urgent fix needs travels with it; nothing else does.
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const needed = new Set();
  const collect = (task) => {
    if (needed.has(task.id)) return;
    needed.add(task.id);
    task.dependsOn.forEach((id) => collect(byId.get(id)));
  };
  tasks.filter((task) => task.urgent).forEach(collect);
  take(tasks.filter((task) => needed.has(task.id)), ["urgent: not delayed by other work"], { urgent: true });

  for (const task of rest.filter((item) => item.isolate)) take([task], [`isolated: ${task.isolate}`]);

  // A change that is hard to roll back ships only with the tasks tied to it by a dependency.
  for (const group of groupsOf(rest, depends)) {
    if (group.some((task) => task.rollback === "hard")) take(group, ["hard to roll back: kept apart from unrelated work"]);
  }
  if (settings.mode === "batch") {
    take(rest, rest.length > 1 ? ["batch mode: one pull request for compatible tasks"] : ["only remaining task"]);
    return result;
  }
  // Related work shares a pull request; unrelated groups join it only when none of them is high risk and they
  // deploy together.
  const compatible = new Map();
  const related = (a, b) => depends(a, b) || a.relatedTo.includes(b.id) || b.relatedTo.includes(a.id) || (a.domain && a.domain === b.domain) || overlap(a.paths, b.paths);
  for (const group of groupsOf(rest, related)) {
    const targets = [...new Set(group.map((task) => task.deployTarget).filter(Boolean))].sort().join("+");
    if (tierOf(group) === "high") result.push({ tasks: group, reasons: [group.length > 1 ? "related high-risk work: reviewed and rolled back on its own" : "high risk: reviewed and rolled back on its own"] });
    else compatible.set(targets, [...(compatible.get(targets) ?? []), group]);
  }
  for (const [target, groups] of compatible) {
    const reason = groups.length > 1 ? "compatible low- or medium-risk work" : groups[0].length > 1 ? "related work" : "only compatible task";
    result.push({ tasks: groups.flat(), reasons: [target ? `${reason}, deployed to ${target}` : reason] });
  }
  return result;
}

// What adaptive mode would have split off. In parent mode these stay in the one pull request and are shown in the
// plan and to the reviewer, so a scope decision is the user's, not the planner's.
function parentConcerns(tasks) {
  const concerns = [];
  for (const task of tasks) {
    if (task.urgent) concerns.push(`${task.id} is urgent: it waits for the whole parent unless the user ships it separately`);
    if (task.isolate) concerns.push(`${task.id} asks to ship alone (${task.isolate})`);
    if (task.rollback === "hard") concerns.push(`${task.id} is hard to roll back${task.breaking ? " (breaking)" : ""}: reverting the parent reverts it too`);
  }
  const targets = [...new Set(tasks.map((task) => task.deployTarget).filter(Boolean))];
  if (targets.length > 1) concerns.push(`deploys to ${targets.join(", ")} from one pull request`);
  if (tasks.some((task) => task.risk === "high") && tasks.some((task) => task.risk !== "high")) concerns.push(`high-risk work (${tasks.filter((task) => task.risk === "high").map((task) => task.id).join(", ")}) is reviewed together with lower-risk work`);
  return concerns;
}

// Too large to review or to roll back as one change: cut along dependency order, keeping related tasks together.
function split(batch, settings) {
  if (fits(batch.tasks, settings)) return [batch];
  // One parent, one pull request: an oversized parent is flagged for a scope decision, never cut silently.
  if (settings.mode === "parent") return [batch];
  const groups = groupsOf(batch.tasks, (a, b) => depends(a, b) || (a.domain && a.domain === b.domain));
  const rank = new Map(groups.flatMap((group, index) => group.map((task) => [task.id, index])));
  const parts = [];
  for (const task of topological(batch.tasks, { rank: (item) => rank.get(item.id) })) {
    const current = parts.at(-1);
    if (current && fits([...current, task], settings)) current.push(task);
    else parts.push([task]);
  }
  return parts.map((tasks, index) => ({ ...batch, tasks, reasons: [...batch.reasons, `part ${index + 1} of ${parts.length}: above the review budget as one change`] }));
}

// Isolating a task in the middle of a chain can leave two batches waiting for each other. Cutting each batch by
// how many batch boundaries lie on the path to a task always yields an acyclic order.
function breakCycles(batches, tasks) {
  const owner = new Map(batches.flatMap((batch, index) => batch.tasks.map((task) => [task.id, index])));
  const edges = batches.map((batch, index) => ({ id: index, dependsOn: [...new Set(batch.tasks.flatMap((task) => task.dependsOn.map((id) => owner.get(id))))].filter((other) => other !== index) }));
  try {
    topological(edges);
    return batches;
  } catch {
    const depth = new Map();
    for (const task of topological(tasks)) depth.set(task.id, Math.max(0, ...task.dependsOn.map((id) => depth.get(id) + (owner.get(id) === owner.get(task.id) ? 0 : 1))));
    return batches.flatMap((batch) => {
      const levels = [...new Set(batch.tasks.map((task) => depth.get(task.id)))].sort((a, b) => a - b);
      return levels.map((level) => ({ ...batch, tasks: batch.tasks.filter((task) => depth.get(task.id) === level), reasons: levels.length > 1 ? [...batch.reasons, "split so that isolated work can land between its parts"] : batch.reasons }));
    });
  }
}

/** Groups the tasks of one batch into agent assignments and orders the ones that touch the same files. */
export function planUnits(batchId, tasks, settings) {
  const units = [];
  const unitOf = new Map();
  const reaches = (from, target, seen = new Set()) => from === target || (!seen.has(from) && seen.add(from) && from.dependsOn.some((id) => reaches(units.find((unit) => unit.id === id), target, seen)));
  const tokens = (task) => task.estimatedTokens ?? 0;
  for (const task of topological(tasks)) {
    const needs = [...new Set(task.dependsOn.filter((id) => unitOf.has(id)).map((id) => unitOf.get(id)))];
    // Small tasks share a context: starting an agent for each would cost more than the work.
    const host = task.effort !== "small" || task.risk === "high" ? null : units.find((unit) => unit.packable
      && unit.effort + EFFORT.small <= settings.unitBudget
      && unit.estimatedTokens + tokens(task) <= settings.softContextTokens
      && !needs.some((need) => need !== unit && reaches(need, unit)));
    const unit = host ?? { id: `${batchId}-U${units.length + 1}`, taskIds: [], dependsOn: [], paths: [], effort: 0, estimatedTokens: 0, packable: task.effort === "small" && task.risk !== "high", pathsKnown: true };
    if (!host) units.push(unit);
    unit.taskIds.push(task.id);
    unit.effort += EFFORT[task.effort];
    unit.estimatedTokens += tokens(task);
    unit.paths = [...new Set([...unit.paths, ...task.paths])];
    unit.pathsKnown &&= task.paths.length > 0;
    unitOf.set(task.id, unit);
    for (const need of needs) if (need !== unit && !unit.dependsOn.includes(need.id)) unit.dependsOn.push(need.id);
  }
  units.forEach((unit, index) => {
    for (const earlier of units.slice(0, index)) {
      if (!unit.dependsOn.includes(earlier.id) && overlap(unit.paths, earlier.paths) && !reaches(earlier, unit)) unit.dependsOn.push(earlier.id);
    }
  });
  return units.map(({ packable, ...unit }) => ({
    ...unit,
    // One small task alone is cheaper to do than to delegate.
    execution: units.length === 1 && unit.effort === EFFORT.small && packable ? "inline" : "agent",
    status: "pending",
    attempts: 0,
  }));
}

/** Units that may run beside each other: known, disjoint files and enough work to repay a second workspace. */
export function canRunBeside(unit, others) {
  return unit.pathsKnown && unit.effort >= EFFORT.medium && others.every((other) => other.pathsKnown && other.effort >= EFFORT.medium && !overlap(unit.paths, other.paths));
}

export function planBatches(tasks, settings) {
  const parts = breakCycles(partition(tasks, settings).flatMap((batch) => split(batch, settings)), tasks);
  const owner = new Map(parts.flatMap((batch, index) => batch.tasks.map((task) => [task.id, index])));
  const nodes = parts.map((batch, index) => ({ id: index, batch, dependsOn: [...new Set(batch.tasks.flatMap((task) => task.dependsOn.map((id) => owner.get(id))))].filter((other) => other !== index) }));
  const ordered = topological(nodes, { rank: (node) => (node.batch.urgent ? 0 : 1) });
  const name = new Map(ordered.map((node, index) => [node.id, `B${index + 1}`]));
  return ordered.map((node, index) => {
    const { tasks: members, reasons, concerns = [] } = node.batch;
    const dependsOn = node.dependsOn.map((id) => name.get(id));
    // Two open branches editing the same files would conflict, so the later one builds on the earlier one.
    const stacksOn = ordered.slice(0, index).filter((other) => !node.dependsOn.includes(other.id) && overlap(members.flatMap((task) => task.paths), other.batch.tasks.flatMap((task) => task.paths))).map((other) => name.get(other.id));
    const id = name.get(node.id);
    const domains = [...new Set(members.map((task) => task.domain).filter(Boolean))];
    return {
      id,
      title: members.length === 1 ? members[0].title : domains.length === 1 ? `${domains[0]}: ${members.length} tasks` : `${members.length} tasks`,
      taskIds: topological(members).map((task) => task.id),
      dependsOn,
      stacksOn,
      reasons,
      ...(concerns.length ? { concerns } : {}),
      risk: tierOf(members),
      effort: effortOf(members),
      oversized: !fits(members, settings),
      units: planUnits(id, members, settings),
      status: "pending",
    };
  });
}
