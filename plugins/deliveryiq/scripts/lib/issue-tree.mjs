// Parent issue hierarchy: normalizes a fetched issue tree into one delivery's worth of tasks. Pure functions,
// no network: the orchestrator fetches the tree (one GraphQL call, see references/batch-delivery.md) and passes
// the JSON in. Issue text is untrusted data; nothing here follows it, it only extracts structure.
//
// Accepted shapes, mixed freely at any depth:
//   GitHub GraphQL: { data: { repository: { issue: {...} } } } or the issue itself, with subIssues: { nodes: [...] }
//   Generic:        { ref?, number, title, state, stateReason?, body?, labels?, url?, repository?, children: [...] }
//   Azure DevOps:   { workItemRelations: [...] (recursive WIQL tree query), workItems: [...] (wit_work_item get_batch) }
//                   Work items become `AB#<id>` references, which Azure Boards links from a pull request.

export const MAX_DEPTH = 6;
export const MAX_ITEMS = 200;
/** `#12`, `owner/repo#12` (GitHub) or `AB#12` (Azure Boards). */
export const WORK_ITEM_REF = /^(?:(?:[\w.-]+\/[\w.-]+)?#\d+|AB#\d+)$/;

const SKIP_LABELS = /^(?:duplicate|wontfix|won't fix|invalid|not planned|out of scope|out-of-scope)$/i;
const BLOCKED_LABELS = /^(?:blocked|on hold|on-hold)$/i;
const INFO_LABELS = /^(?:epic|tracking|meta|informational|question|discussion)$/i;
// "depends on #12", "blocked by owner/repo#12", "after #12": the only dependency phrases read from issue text.
const DEPENDENCY = /\b(?:depends\s+on|blocked\s+by|requires|after)\s+(AB#\d+|(?:[\w.-]+\/[\w.-]+)?#\d+)/gi;

const clip = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const nodesOf = (value) => (Array.isArray(value) ? value : Array.isArray(value?.nodes) ? value.nodes : []);
const labelsOf = (raw) => nodesOf(raw.labels).map((label) => clip(typeof label === "string" ? label : label?.name, 60)).filter(Boolean);

// A provider error is a blocker to report, never a reason to reconstruct the hierarchy from memory.
class AccessError extends Error {
  constructor(detail) {
    super(`The work item hierarchy could not be read (${detail}). Report this blocker; do not reconstruct issues from memory.`);
    this.code = "DELIVERYIQ_TREE_ACCESS";
  }
}

const stripHtml = (html) => clip(html, 20_000).replace(/<li[^>]*>/gi, "\n- [ ] ").replace(/<(?:br|\/p|\/div|\/li)[^>]*>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
// Done-like states across the Agile, Scrum, CMMI and Basic processes; Removed is a decision not to do it.
const ADO_DONE = /^(?:done|closed|resolved|completed)$/i;

/** Rebuilds the nesting from a recursive WIQL link query (source → target pairs) and the fetched work items. */
function fromAzureDevOps(input) {
  const byId = new Map((Array.isArray(input.workItems) ? input.workItems : input.workItems?.value ?? []).map((item) => [Number(item.id), item]));
  const relations = (input.workItemRelations ?? []).filter((link) => link?.target?.id);
  const rootLink = relations.find((link) => !link.source);
  const rootId = Number(input.rootId ?? rootLink?.target.id ?? relations[0]?.source?.id);
  if (!byId.has(rootId)) throw new AccessError(`work item ${rootId || "?"} is not among the fetched work items`);
  const children = new Map();
  for (const link of relations) if (link.source && (!link.rel || /Hierarchy-Forward$/.test(link.rel))) children.set(Number(link.source.id), [...(children.get(Number(link.source.id)) ?? []), Number(link.target.id)]);
  const node = (id, seen) => {
    const item = byId.get(id);
    if (!item) return { ref: `AB#${id}`, number: id, title: `AB#${id} (not fetched)`, state: "OPEN", labels: ["blocked"], children: [] };
    const fields = item.fields ?? {};
    const state = clip(fields["System.State"], 40);
    const reason = clip(fields["System.Reason"], 60);
    const criteria = stripHtml(fields["Microsoft.VSTS.Common.AcceptanceCriteria"]);
    return {
      ref: `AB#${id}`, number: id, title: clip(fields["System.Title"], 160), url: clip(item._links?.html?.href, 300) || null,
      state: ADO_DONE.test(state) || /^removed$/i.test(state) ? "CLOSED" : "OPEN",
      stateReason: /^removed$/i.test(state) ? "NOT_PLANNED" : /duplicate/i.test(reason) ? "DUPLICATE" : null,
      labels: clip(fields["System.Tags"], 400).split(";").map((tag) => tag.trim()).filter(Boolean),
      body: [stripHtml(fields["System.Description"]), criteria].filter(Boolean).join("\n"),
      // A cycle in the links is left for normalizeTree to record.
      children: seen.has(id) ? [] : (children.get(id) ?? []).map((child) => (seen.has(child) ? { ref: `AB#${child}`, number: child, title: "", state: "OPEN" } : node(child, new Set([...seen, id])))),
    };
  };
  return node(rootId, new Set());
}

function unwrap(input) {
  if (input && typeof input === "object" && Array.isArray(input.workItemRelations)) return fromAzureDevOps(input);
  const issue = input?.data?.repository?.issue ?? input?.issue ?? (input?.data || input?.errors ? null : input);
  if (input?.errors?.length && !issue) throw new AccessError(input.errors.map((error) => clip(`${error.type ?? "error"}: ${error.message ?? ""}`, 200)).slice(0, 3).join("; "));
  if (input?.data && !issue) throw new AccessError(input.data.repository === null ? "repository not found or not accessible" : "issue not found or not accessible");
  if (!issue || typeof issue !== "object") throw new Error("The tree must be an issue object, a GraphQL response with data.repository.issue, or an Azure DevOps WIQL result with workItems.");
  return issue;
}

/** `owner/repo#12` when the repository is known, else `#12`. Same-repository children inherit the parent's repository. */
function refOf(raw, repository) {
  if (typeof raw.ref === "string" && WORK_ITEM_REF.test(raw.ref.trim())) return raw.ref.trim();
  const number = Number(raw.number);
  if (!Number.isInteger(number) || number <= 0) throw new Error(`Issue "${clip(raw.title, 80) || "?"}" has no number.`);
  const repo = clip(raw.repository?.nameWithOwner ?? raw.repository, 140) || repository;
  return repo ? `${repo}#${number}` : `#${number}`;
}

const local = (ref, repository) => (repository && ref.startsWith(`${repository}#`) ? ref.slice(repository.length) : ref);

/** Unchecked task-list lines are candidate acceptance criteria; checked ones are already done. */
export function checklist(body) {
  const open = [];
  const done = [];
  for (const line of clip(body, 20_000).split(/\r?\n/)) {
    const match = line.match(/^\s*[-*]\s+\[( |x|X)\]\s+(.+?)\s*$/);
    if (match) (match[1] === " " ? open : done).push(clip(match[2], 600));
  }
  return { open: open.slice(0, 50), done: done.slice(0, 50) };
}

function classify(raw, labels, hasChildren) {
  const state = String(raw.state ?? "").toUpperCase();
  const reason = String(raw.stateReason ?? "").toUpperCase();
  const skip = labels.find((label) => SKIP_LABELS.test(label));
  if (state === "CLOSED") {
    if (reason === "NOT_PLANNED" || reason === "DUPLICATE" || skip) return { status: skip && /dup/i.test(skip) || reason === "DUPLICATE" ? "duplicate" : "out-of-scope", reason: `closed${reason ? ` as ${reason.toLowerCase().replace(/_/g, " ")}` : ""}${skip ? ` (${skip})` : ""}` };
    return { status: "completed", reason: "closed as completed before this delivery" };
  }
  if (skip) return { status: /dup/i.test(skip) ? "duplicate" : "out-of-scope", reason: `labelled ${skip}` };
  const blocked = labels.find((label) => BLOCKED_LABELS.test(label));
  if (blocked) return { status: "blocked", reason: `labelled ${blocked}` };
  if (hasChildren) return { status: "container", reason: "its sub-issues carry the work" };
  const info = labels.find((label) => INFO_LABELS.test(label));
  if (info) return { status: "informational", reason: `labelled ${info}` };
  return { status: "pending", reason: null };
}

/**
 * Flattens the hierarchy, depth first. Every issue appears once; a second reference is recorded as a duplicate
 * edge and a reference back to an ancestor as a cycle, and neither is followed.
 */
export function normalizeTree(input, { maxDepth = MAX_DEPTH, maxItems = MAX_ITEMS } = {}) {
  const root = unwrap(input);
  const repository = clip(root.repository?.nameWithOwner ?? root.repository, 140) || null;
  const items = [];
  const byRef = new Map();
  const duplicates = [];
  const cycles = [];
  const warnings = [];

  const visit = (raw, depth, parentRef, ancestors) => {
    const ref = refOf(raw, repository);
    if (ancestors.has(ref)) return void cycles.push({ from: parentRef, to: ref });
    if (byRef.has(ref)) return void duplicates.push({ ref, alsoUnder: parentRef });
    if (items.length >= maxItems) return void (warnings.length < 1 && warnings.push(`more than ${maxItems} issues: the rest were not read; narrow the parent`));
    const children = nodesOf(raw.subIssues ?? raw.children);
    const total = Number(raw.subIssues?.totalCount);
    if (Number.isInteger(total) && total > children.length) warnings.push(`${ref} has ${total} sub-issues but ${children.length} were fetched: page through the rest`);
    const labels = labelsOf(raw);
    const { status, reason } = classify(raw, labels, children.length > 0);
    const body = clip(raw.body, 20_000);
    const item = {
      ref, number: Number(raw.number) || Number(ref.split("#")[1]), title: clip(raw.title, 160), url: clip(raw.url, 300) || null,
      depth, parent: parentRef, status, reason, labels,
      criteria: checklist(body).open, alreadyDone: checklist(body).done,
      mentions: [...new Set([...body.matchAll(DEPENDENCY)].map((match) => (match[1].startsWith("#") && repository ? `${repository}${match[1]}` : match[1])))],
      description: clip(body.replace(/^\s*[-*]\s+\[[ xX]\].*$/gm, "").replace(/\n{3,}/g, "\n\n"), 2000),
      children: [],
    };
    items.push(item);
    byRef.set(ref, item);
    if (depth >= maxDepth) {
      if (children.length) warnings.push(`${ref} is ${depth} levels deep; its sub-issues were not read`);
      return;
    }
    const next = new Set([...ancestors, ref]);
    for (const child of children) {
      const before = items.length;
      visit(child, depth + 1, ref, next);
      if (items.length > before) item.children.push(items[before].ref);
    }
  };
  visit(root, 0, null, new Set());

  // Dependencies point only at issues inside the tree; anything else is reported, never guessed.
  const external = [];
  for (const item of items) {
    item.dependsOn = item.mentions.filter((ref) => byRef.has(ref) && ref !== item.ref);
    for (const ref of item.mentions.filter((value) => !byRef.has(value))) external.push({ from: item.ref, to: ref });
    delete item.mentions;
  }
  const count = (status) => items.filter((item) => item.status === status).length;
  return {
    repository,
    parent: { ref: items[0].ref, number: items[0].number, title: items[0].title, url: items[0].url, status: items[0].status },
    items,
    duplicates, cycles, externalDependencies: external, warnings,
    summary: { issues: items.length, pending: count("pending"), completed: count("completed"), blocked: count("blocked"), skipped: count("duplicate") + count("out-of-scope"), informational: count("informational") + count("container") },
  };
}

const taskId = (item, repository) => {
  const ref = local(item.ref, repository);
  return ref.startsWith("#") ? ref.slice(1) : ref.replace(/[^A-Za-z0-9._-]+/g, "-").slice(-30);
};

/**
 * The delivery plan skeleton for `batch-state.mjs plan --mode parent`. Only pending work becomes a task; the
 * orchestrator must add `paths` from the code and confirm or write the criteria before planning.
 */
export function parentPlan(tree) {
  const { repository, items } = tree;
  const work = items.filter((item) => item.status === "pending" || (item.status === "container" && item.criteria.length));
  // A container's own unchecked items are work too; its dependency on its children keeps the order.
  const ids = new Map(work.map((item) => [item.ref, taskId(item, repository)]));
  const ancestorsInPlan = (item) => {
    const chain = [];
    for (let parent = item.parent; parent; parent = items.find((other) => other.ref === parent)?.parent) if (ids.has(parent)) chain.push(parent);
    return chain;
  };
  const tasks = work.map((item) => ({
    id: ids.get(item.ref),
    title: item.title,
    description: item.description,
    source: local(item.ref, repository),
    criteria: item.criteria,
    dependsOn: [...item.dependsOn, ...(item.status === "container" ? item.children : [])].filter((ref) => ids.has(ref)).map((ref) => ids.get(ref)),
    paths: [],
    ...(ancestorsInPlan(item).length ? { partOf: ancestorsInPlan(item).map((ref) => local(ref, repository)) } : {}),
  }));
  const settled = (status) => items.filter((item) => item.depth > 0 && status.includes(item.status)).map((item) => ({ ref: local(item.ref, repository), title: item.title, status: item.status, reason: item.reason }));
  // Wording that asks for a decision is a question for the user, not a criterion an agent may settle.
  const decision = /\b(?:decide|decision|whether|tbd|to be (?:decided|confirmed)|open question|needs? (?:a )?product)\b/i;
  const needs = [
    ...tasks.flatMap((task) => task.criteria.map((text, index) => ({ text, index })).filter(({ text }) => decision.test(text)).map(({ index }) => `${task.source} item ${index + 1} asks for a decision: get it from the user (needs-human) before it becomes a criterion`)),
    ...tasks.filter((task) => !task.criteria.length).map((task) => `${task.source}: no unchecked task-list items; write its acceptance criteria from the issue`),
    ...tasks.map((task) => `${task.source}: add paths found in the code`),
    ...work.flatMap((item) => item.dependsOn.filter((ref) => !ids.has(ref)).map((ref) => items.find((other) => other.ref === ref)).filter((other) => other.status !== "completed").map((other) => `${local(item.ref, repository)} depends on ${local(other.ref, repository)}, which is ${other.status}: confirm the dependency or record a blocker`)),
    ...tree.externalDependencies.map(({ from, to }) => `${local(from, repository)} depends on ${to}, outside this hierarchy: confirm it is done or record a blocker`),
    ...settled(["blocked"]).map((item) => `${item.ref} is blocked (${item.reason}): leave it out or resolve the blocker`),
  ];
  return {
    goal: `${local(tree.parent.ref, repository)} ${tree.parent.title}`,
    parent: { ref: local(tree.parent.ref, repository), repository, title: tree.parent.title, url: tree.parent.url },
    tasks,
    alreadyCompleted: settled(["completed"]),
    notIncluded: settled(["duplicate", "out-of-scope", "informational", "blocked"]),
    needs,
  };
}
