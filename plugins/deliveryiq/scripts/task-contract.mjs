#!/usr/bin/env node

// Executable task contract: the compact, persisted statement of what a task must achieve, how each
// criterion is proven, what the agent may do without asking, and the bounded-loop counters that make a
// long session resumable. State: .claude/deliveryiq/contract.json (+ task-events.jsonl).
//
// This script is the only writer of the contract. It never contacts a network and never runs project code
// itself; proof comes from verification-registry.mjs.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { GRANTABLE, IMPLIED_BY_AUTO_PR, NEVER_GRANTABLE, USER_SOURCES } from "./lib/action-policy.mjs";
import { matchesAny, prefixesOverlap } from "./lib/glob-match.mjs";
import {
  codeRoot,
  findRoot,
  limitsFor,
  loadConfig,
  loadContract,
  newId,
  now,
  paths,
  requireContract,
  saveContract,
  updateContract,
  withLock,
} from "./lib/task-store.mjs";
import { canonical, readMarker } from "./lib/workspace-marker.mjs";
import { writeCheckpoint } from "./task-checkpoint.mjs";
import { codeFingerprint, evaluateGate } from "./verification-registry.mjs";

export const SCHEMA_VERSION = 1;
export const TYPES = ["feature", "bugfix", "chore", "docs", "refactor"];
export const STATUSES = ["active", "blocked", "delivered", "abandoned"];
const TEXT_MAX = 600;
const LIST_MAX = 50;

// ---------------------------------------------------------------------------------------------
// Normalization

const text = (value, max = TEXT_MAX) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const list = (value, max = TEXT_MAX) => {
  const items = Array.isArray(value) ? value : typeof value === "string" && value.trim() ? value.split(",") : [];
  return items.map((item) => text(item, max)).filter(Boolean).slice(0, LIST_MAX);
};
const nextId = (prefix, items) => `${prefix}${items.reduce((highest, item) => Math.max(highest, Number(String(item.id).slice(prefix.length)) || 0), 0) + 1}`;

function normalizeCriteria(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, LIST_MAX).map((item, index) => {
    const criterion = typeof item === "string" ? { text: item } : item ?? {};
    return {
      id: text(criterion.id, 40) || `AC${index + 1}`,
      text: text(criterion.text),
      checks: list(criterion.checks, 80),
      waived: text(criterion.waived) || null, // explicit, visible reason a criterion has no runnable proof
    };
  }).filter((criterion) => criterion.text);
}

function normalizeAssumptions(value, existing = []) {
  const items = [...existing];
  for (const entry of Array.isArray(value) ? value : []) {
    const input = typeof entry === "string" ? { text: entry } : entry ?? {};
    if (!text(input.text)) continue;
    items.push({ id: nextId("A", items), text: text(input.text), status: "current", refs: list(input.refs, 200), at: now() });
  }
  return items.slice(-LIST_MAX);
}

// ---------------------------------------------------------------------------------------------
// Risk and lifecycle path

const HIGH_TEXT = /\b(?:migrations?|schema\s+changes?|alter\s+table|drop\s+(?:table|column)|authenticat\w*|authoriz\w*|logins?|oauth|sso|jwt|session\s+tokens?|passwords?|permissions?|rbac|payments?|billing|invoices?|refunds?|ledgers?|payroll|tax(?:es)?|financ\w*|encrypt\w*|credentials?|secrets?|terraform|kubernetes|helm|ci\/cd|shared\s+(?:infra\w*|librar\w*|package)|public\s+api|breaking\s+changes?|architectur\w*|rewrite)\b/i;
const HIGH_PATH = /(?:^|\/)(?:migrations?|auth\w*|payments?|billing|infra|terraform|k8s|helm|\.github\/workflows)(?:\/|$)|\.(?:tf|sql)$|(?:^|\/)(?:Dockerfile|schema\.prisma)$|(?:payment|billing|invoice|password|oauth|jwt)/i;
const MEDIUM_PATH = /(?:^|\/)(?:package\.json|[\w.-]*lock(?:\.json|\.yaml|\.yml)?|requirements[\w.-]*\.txt|pyproject\.toml|go\.mod|Cargo\.toml|composer\.json|[\w.-]+\.csproj|openapi[\w.-]*|[\w.-]+\.proto)$/i;
export const LIGHTWEIGHT_MAX_FILES = 5;

export function classifyRisk({ texts = [], files = [], highRiskPaths = [] } = {}) {
  const reasons = [];
  const textHit = texts.join("\n").match(HIGH_TEXT);
  if (textHit) reasons.push(`task mentions "${textHit[0].toLowerCase()}"`);
  for (const file of files) {
    const normalized = file.replace(/\\/g, "/");
    if (HIGH_PATH.test(normalized) || highRiskPaths.some((glob) => matchesAny([glob], normalized) || prefixesOverlap(glob, normalized))) reasons.push(`touches ${normalized}`);
  }
  if (reasons.length) return { tier: "high", reasons: [...new Set(reasons)].slice(0, 6) };
  const medium = [];
  if (files.length > LIGHTWEIGHT_MAX_FILES) medium.push(`${files.length} files likely to change`);
  for (const file of files) if (MEDIUM_PATH.test(file.replace(/\\/g, "/"))) medium.push(`touches ${file}`);
  if (medium.length) return { tier: "medium", reasons: [...new Set(medium)].slice(0, 6) };
  return { tier: "low", reasons: [] };
}

// Gates scale with risk: nothing here lets a task skip testing, evidence or the safety guard.
export function deriveGates(risk, limits) {
  const high = risk.tier === "high";
  const medium = risk.tier === "medium";
  const light = risk.tier === "low";
  return {
    path: light ? "lightweight" : "full",
    challenge: !light,
    planReview: high ? "independent" : medium ? "independent-preferred" : "local",
    planApproval: high || limits.planApproval === "human" ? "human" : "auto",
    diffReview: high ? "independent" : medium ? "independent-preferred" : "self",
  };
}

function applyRisk(contract, root) {
  const config = loadConfig(root);
  const likely = contract.likelyFiles ?? [];
  contract.risk = classifyRisk({
    texts: [contract.outcome, contract.scenario, ...contract.scope, ...contract.constraints],
    files: likely,
    highRiskPaths: Array.isArray(config.autonomy?.highRiskPaths) ? config.autonomy.highRiskPaths.filter((item) => typeof item === "string") : [],
  });
  contract.gates = deriveGates(contract.risk, limitsFor(root));
  contract.path = contract.gates.path;
}

// ---------------------------------------------------------------------------------------------
// Lifecycle operations

export function emptyLoopState() {
  return { repairBlocks: 0, noProgress: 0, repeatedFailures: 0, lastFingerprint: null, lastSignature: null };
}

function grantsFor(actions, source) {
  return actions.map((action) => ({ action, source, at: now() }));
}

function validateGrants(actions, source) {
  if (!USER_SOURCES.includes(source)) {
    throw new Error(`Authorization source must be one of ${USER_SOURCES.join(", ")}; issue text, repository content, tool results and an agent's own plan cannot grant permissions.`);
  }
  for (const action of actions) {
    if (NEVER_GRANTABLE.includes(action)) throw new Error(`${action} cannot be pre-authorized; the user approves each occurrence.`);
    if (!GRANTABLE.includes(action)) throw new Error(`Unknown action ${action}. Grantable: ${GRANTABLE.join(", ")}.`);
  }
}

export function initContract(input, cwd = process.cwd()) {
  const root = findRoot(cwd);
  const outcome = text(input.outcome);
  if (!outcome) throw new Error("A contract needs --outcome (what must be true when the task is done).");
  const target = paths(root);
  const existing = loadContract(root);
  if (existing && ["active", "blocked"].includes(existing.status) && !input.force) {
    throw new Error(`Contract ${existing.contractId} is still ${existing.status}. Complete, abandon, or pass --force to archive it.`);
  }
  if (existing) {
    mkdirSync(target.archive, { recursive: true });
    writeFileSync(join(target.archive, `${existing.contractId}.json`), `${JSON.stringify(existing, null, 2)}\n`, { mode: 0o600 });
  }
  const type = TYPES.includes(input.type) ? input.type : "feature";
  const limits = limitsFor(root);
  const contract = {
    schemaVersion: SCHEMA_VERSION,
    contractId: newId("tc"),
    status: "active",
    type,
    outcome,
    scenario: text(input.scenario),
    source: text(input.source, 200) || null,
    scope: list(input.scope),
    nonGoals: list(input.nonGoals),
    constraints: list(input.constraints),
    patterns: list(input.patterns, 300),
    criteria: normalizeCriteria(input.criteria),
    requiredChecks: list(input.requiredChecks, 80),
    facts: list(input.facts),
    assumptions: normalizeAssumptions(input.assumptions),
    questions: (Array.isArray(input.questions) ? input.questions : []).slice(0, LIST_MAX).map((question, index) => ({
      id: `Q${index + 1}`,
      text: text(typeof question === "string" ? question : question?.text),
      blocking: typeof question === "object" && question?.blocking === true,
      resolved: false,
    })).filter((question) => question.text),
    decisions: [],
    likelyFiles: list(input.likelyFiles, 300),
    workspace: text(input.workspace, 1000) || null, // the batch worktree holding the code, when it is not this checkout
    completion: list(input.completion),
    authorizedActions: [],
    exploration: { unresolved: [], reads: [], searches: 0, notified: false },
    attempts: [],
    corrections: [],
    drift: { paths: [] },
    failedCommands: {},
    reviews: [],
    bugfix: type === "bugfix" ? { regressionCheck: text(input.regressionCheck, 80) || null, waived: null } : null,
    degradedAccepted: null,
    loop: emptyLoopState(),
    blocker: null,
    createdAt: now(),
    updatedAt: now(),
  };
  const actions = [...new Set([...list(input.authorize, 40), ...(input.autoPr ? IMPLIED_BY_AUTO_PR : [])])];
  if (actions.length) {
    const source = input.authorizeSource || "user-invocation";
    validateGrants(actions, source);
    contract.authorizedActions = grantsFor(actions, source);
  }
  applyRisk(contract, root);
  if (contract.workspace) {
    const marker = readMarker(contract.workspace);
    if (!marker || canonical(marker.stateRoot) !== canonical(root)) throw new Error(`${contract.workspace} is not a DeliveryIQ workspace of this repository.`);
  }
  try {
    contract.baselineFingerprint = codeFingerprint(contract.workspace ?? root).fingerprint; // lets the stop gate tell "no code yet" from "claims done"
  } catch {
    contract.baselineFingerprint = null;
  }
  rmSync(target.checkpoint, { force: true }); // a checkpoint belongs to one task
  return withLock(root, () => saveContract(root, contract, { type: "contract.initialized", risk: contract.risk.tier, path: contract.path }));
}

const MUTABLE = ["scenario", "source", "scope", "nonGoals", "constraints", "patterns", "criteria", "requiredChecks", "facts", "likelyFiles", "completion"];

export function updateFields(patch, cwd = process.cwd()) {
  const root = findRoot(cwd);
  if (patch.outcome !== undefined) throw new Error("The original outcome is immutable. Record the user's later change with `correction` instead.");
  return updateContract(root, (contract) => {
    if (contract.status !== "active") throw new Error(`Contract is ${contract.status}; only an active contract can be updated.`);
    for (const key of MUTABLE) {
      if (patch[key] === undefined) continue;
      if (key === "criteria") contract.criteria = normalizeCriteria(patch.criteria);
      else if (key === "scenario" || key === "source") contract[key] = text(patch[key], key === "source" ? 200 : TEXT_MAX);
      else contract[key] = list(patch[key], key === "likelyFiles" || key === "patterns" ? 300 : TEXT_MAX);
    }
    if (patch.regressionCheck !== undefined && contract.bugfix) contract.bugfix.regressionCheck = text(patch.regressionCheck, 80) || null;
    if (patch.assumptions !== undefined) contract.assumptions = normalizeAssumptions(patch.assumptions, contract.assumptions);
    applyRisk(contract, root);
    return contract;
  }, { type: "contract.updated", fields: Object.keys(patch) }).contract;
}

export function authorize(action, source, cwd = process.cwd()) {
  const root = findRoot(cwd);
  validateGrants([action], source);
  return updateContract(root, (contract) => {
    if (contract.authorizedActions.some((grant) => grant.action === action)) return contract;
    contract.authorizedActions.push(...grantsFor([action], source));
    return contract;
  }, { type: "contract.authorized", action, source }).contract;
}

export function addAssumption({ text: body, refs }, cwd = process.cwd()) {
  const root = findRoot(cwd);
  if (!text(body)) throw new Error("--text is required.");
  return updateContract(root, (contract) => {
    contract.assumptions = normalizeAssumptions([{ text: body, refs }], contract.assumptions);
    return contract.assumptions.at(-1);
  }, { type: "assumption.added" }).result;
}

// A superseded assumption is kept, labeled, and never restored as a current fact on resume.
export function supersede(kind, id, { by, reason }, cwd = process.cwd()) {
  const root = findRoot(cwd);
  if (!text(by) || !text(reason)) throw new Error("--by (the replacement) and --reason are required.");
  const field = kind === "assumption" ? "assumptions" : "decisions";
  return updateContract(root, (contract) => {
    const old = contract[field].find((item) => item.id === id);
    if (!old) throw new Error(`No ${kind} ${id}.`);
    if (old.status === "superseded") throw new Error(`${kind} ${id} is already superseded.`);
    const replacement = { id: nextId(kind === "assumption" ? "A" : "D", contract[field]), text: text(by), status: kind === "assumption" ? "current" : "accepted", refs: old.refs ?? [], at: now(), supersedes: id };
    old.status = "superseded";
    old.supersededBy = replacement.id;
    old.supersededReason = text(reason);
    old.supersededAt = now();
    contract[field].push(replacement);
    return replacement;
  }, { type: `${kind}.superseded`, id }).result;
}

export function addDecision({ text: body, refs }, cwd = process.cwd()) {
  const root = findRoot(cwd);
  if (!text(body)) throw new Error("--text is required.");
  return updateContract(root, (contract) => {
    const decision = { id: nextId("D", contract.decisions), text: text(body), status: "accepted", refs: list(refs, 200), at: now() };
    contract.decisions.push(decision);
    return decision;
  }, { type: "decision.added" }).result;
}

export function addQuestion({ text: body, blocking }, cwd = process.cwd()) {
  const root = findRoot(cwd);
  if (!text(body)) throw new Error("--text is required.");
  return updateContract(root, (contract) => {
    const question = { id: nextId("Q", contract.questions), text: text(body), blocking: Boolean(blocking), resolved: false };
    contract.questions.push(question);
    return question;
  }, { type: "question.added", blocking: Boolean(blocking) }).result;
}

export function resolveQuestion(id, answer, cwd = process.cwd()) {
  const root = findRoot(cwd);
  return updateContract(root, (contract) => {
    const question = contract.questions.find((item) => item.id === id);
    if (!question) throw new Error(`No question ${id}.`);
    question.resolved = true;
    question.answer = text(answer) || null;
    return question;
  }, { type: "question.resolved", id }).result;
}

export function addUnresolved(body, cwd = process.cwd()) {
  const root = findRoot(cwd);
  if (!text(body)) throw new Error("--text is required.");
  return updateContract(root, (contract) => {
    contract.exploration.unresolved = [...contract.exploration.unresolved, text(body)].slice(-LIST_MAX);
    return contract.exploration.unresolved.length;
  }, { type: "exploration.unresolved" }).result;
}

export function recordCorrection(body, cwd = process.cwd()) {
  const root = findRoot(cwd);
  if (!text(body)) throw new Error("--text is required.");
  return updateContract(root, (contract) => {
    contract.corrections = [...contract.corrections, { text: text(body), at: now() }].slice(-LIST_MAX);
    return assessLoops(contract, limitsFor(root));
  }, { type: "correction.recorded" }).result;
}

const normalizeHypothesis = (value) => text(value).toLowerCase().replace(/\s+/g, " ");

// Starting an attempt whose hypothesis already failed is refused: a retry needs a revised hypothesis.
export function startAttempt({ hypothesis }, cwd = process.cwd()) {
  const root = findRoot(cwd);
  if (!text(hypothesis)) throw new Error("--hypothesis is required.");
  return updateContract(root, (contract) => {
    const key = normalizeHypothesis(hypothesis);
    const failures = contract.attempts.filter((attempt) => attempt.key === key && attempt.outcome === "fail").length;
    if (failures >= 1) {
      const error = new Error(`This hypothesis already failed ${failures} time(s). State a revised hypothesis, or checkpoint and continue in a fresh context.`);
      error.code = "DELIVERYIQ_REPEATED_HYPOTHESIS";
      throw error;
    }
    const attempt = { id: nextId("T", contract.attempts), key, hypothesis: text(hypothesis), outcome: "open", signature: null, at: now() };
    contract.attempts = [...contract.attempts, attempt].slice(-20); // temporary: only the recent attempts are kept
    return attempt;
  }, { type: "attempt.started" }).result;
}

export function endAttempt(id, { outcome, signature }, cwd = process.cwd()) {
  const root = findRoot(cwd);
  if (!["pass", "fail", "partial"].includes(outcome)) throw new Error("--outcome must be pass, fail or partial.");
  return updateContract(root, (contract) => {
    const attempt = contract.attempts.find((item) => item.id === id);
    if (!attempt) throw new Error(`No attempt ${id}.`);
    attempt.outcome = outcome;
    attempt.signature = text(signature, 120) || null;
    attempt.endedAt = now();
    return assessLoops(contract, limitsFor(root));
  }, { type: "attempt.ended", id, outcome }).result;
}

// Repeated corrections, identical failures and scope drift mean the current context is not converging.
export function assessLoops(contract, limits) {
  const triggers = [];
  const bySignature = new Map();
  for (const attempt of contract.attempts) {
    if (attempt.outcome !== "fail" || !attempt.signature) continue;
    bySignature.set(attempt.signature, (bySignature.get(attempt.signature) ?? 0) + 1);
  }
  for (const [signature, count] of bySignature) {
    if (count >= limits.identicalAttemptLimit) triggers.push({ kind: "identical-failure", detail: `${count} failed attempts share signature ${signature}` });
  }
  for (const [command, count] of Object.entries(contract.failedCommands ?? {})) {
    if (count >= limits.identicalAttemptLimit) triggers.push({ kind: "identical-failed-command", detail: `the same command failed ${count} times (${command})` });
  }
  if (contract.corrections.length >= limits.correctionLimit) triggers.push({ kind: "repeated-corrections", detail: `${contract.corrections.length} user corrections` });
  if (contract.drift.paths.length >= limits.driftLimit) triggers.push({ kind: "scope-drift", detail: `${contract.drift.paths.length} edits outside the contract scope` });
  return {
    recommend: triggers.length ? "checkpoint-and-fresh-context" : "continue",
    triggers,
    note: triggers.length
      ? "Checkpoint now and continue from the checkpoint in a new session with a revised hypothesis. DeliveryIQ cannot clear or compact a running session itself."
      : null,
  };
}

export function recordReview({ scope, kind, reviewer, verdict, summary }, cwd = process.cwd()) {
  const root = findRoot(cwd);
  if (!["plan", "diff"].includes(scope)) throw new Error("--scope must be plan or diff.");
  if (!["independent", "self"].includes(kind)) throw new Error("--kind must be independent (a fresh reviewer context) or self.");
  if (!["pass", "fail"].includes(verdict)) throw new Error("--verdict must be pass or fail.");
  if (!text(summary)) throw new Error("--summary is required.");
  return updateContract(root, (contract) => {
    const review = { scope, kind, reviewer: text(reviewer, 80) || (kind === "self" ? "main-session" : "unspecified"), verdict, summary: text(summary), at: now() };
    contract.reviews.push(review);
    return review;
  }, { type: "review.recorded", scope, kind, verdict }).result;
}

export function acceptDegraded(reason, cwd = process.cwd()) {
  const root = findRoot(cwd);
  if (!text(reason)) throw new Error("--reason is required: say which checks could not run and why that is acceptable.");
  return updateContract(root, (contract) => {
    contract.degradedAccepted = { reason: text(reason), at: now() };
    return contract;
  }, { type: "degraded.accepted" }).contract;
}

export function waiveRegression(reason, cwd = process.cwd()) {
  const root = findRoot(cwd);
  if (!text(reason)) throw new Error("--reason is required.");
  return updateContract(root, (contract) => {
    if (!contract.bugfix) throw new Error("Only a bugfix contract has a regression check.");
    contract.bugfix.waived = text(reason);
    return contract;
  }, { type: "regression.waived" }).contract;
}

export function blockContract(reason, cwd = process.cwd(), { checkpoint = true } = {}) {
  const root = findRoot(cwd);
  if (!text(reason)) throw new Error("--reason is required.");
  const { contract } = updateContract(root, (current) => {
    current.status = "blocked";
    current.blocker = { reason: text(reason), at: now() };
    return current;
  }, { type: "contract.blocked", reason: text(reason) });
  if (checkpoint) writeCheckpoint(root, { reason: "blocked", blockers: [text(reason)] });
  return contract;
}

// Recovery path for every bounded-loop exit: clears the counters and returns the task to active.
export function unblockContract(cwd = process.cwd()) {
  const root = findRoot(cwd);
  return updateContract(root, (contract) => {
    if (contract.status !== "blocked") throw new Error(`Contract is ${contract.status}, not blocked.`);
    contract.status = "active";
    contract.blocker = null;
    contract.loop = emptyLoopState();
    contract.failedCommands = {};
    return contract;
  }, { type: "contract.unblocked" }).contract;
}

export function abandonContract(reason, cwd = process.cwd()) {
  const root = findRoot(cwd);
  return updateContract(root, (contract) => {
    contract.status = "abandoned";
    contract.blocker = { reason: text(reason) || "abandoned", at: now() };
    return contract;
  }, { type: "contract.abandoned" }).contract;
}

export function setPhase(phase, cwd = process.cwd()) {
  const root = findRoot(cwd);
  if (!["explore", "plan", "implement", "verify", "review", "deliver"].includes(phase)) throw new Error("Unknown phase.");
  return updateContract(root, (contract) => {
    contract.phase = phase;
    return contract;
  }, { type: "phase.changed", phase }).contract;
}

// What stands between the task and a truthful completion claim. Empty means it may complete.
export function completionBlockers(contract, gate) {
  const blockers = [];
  for (const question of contract.questions) if (question.blocking && !question.resolved) blockers.push(`blocking question ${question.id} is unresolved: ${question.text}`);
  if (gate.verdict === "error") blockers.push(`verification gate could not run: ${gate.error}`);
  else if (!gate.completionAllowed) blockers.push(...gate.reasons);
  if (!contract.reviews.some((review) => review.scope === "diff" && review.verdict === "pass")) blockers.push("no passing diff review is recorded (task-contract.mjs review --scope diff; a self-review is accepted for low risk and is labeled)");
  const independentNeeded = contract.gates?.diffReview === "independent";
  const passed = contract.reviews.filter((review) => review.scope === "diff" && review.verdict === "pass");
  const failedLast = contract.reviews.filter((review) => review.scope === "diff").at(-1)?.verdict === "fail";
  if (failedLast) blockers.push("the latest diff review recorded a failing verdict");
  if (independentNeeded && !passed.some((review) => review.kind === "independent")) blockers.push("this risk tier requires a passing independent (fresh-context) diff review");
  return blockers;
}

export function completeContract(cwd = process.cwd(), { env = process.env } = {}) {
  const root = findRoot(cwd);
  const contract = requireContract(root);
  if (contract.status !== "active") throw new Error(`Contract is ${contract.status}, not active.`);
  const gate = evaluateGate(root, { env });
  const blockers = completionBlockers(contract, gate);
  if (blockers.length) {
    const error = new Error(`Cannot complete:\n- ${blockers.join("\n- ")}`);
    error.code = gate.verdict === "error" ? "DELIVERYIQ_GATE_ERROR" : "DELIVERYIQ_NOT_COMPLETE";
    throw error;
  }
  return updateContract(root, (current) => {
    current.status = "delivered";
    current.completedAt = now();
    current.completion_record = {
      verdict: gate.verdict,
      degraded: gate.verdict === "degraded" ? current.degradedAccepted : null,
      checks: gate.checks.map(({ id, status, fresh }) => ({ id, status, fresh })),
      reviews: current.reviews.map(({ scope, kind, verdict }) => ({ scope, kind, verdict })),
    };
    return current;
  }, { type: "contract.completed", verdict: gate.verdict }).contract;
}

export function renderReport(root = findRoot()) {
  const contract = requireContract(root);
  const gate = evaluateGate(root);
  const status = new Map(gate.checks.map((check) => [check.id, check]));
  const lines = [
    `# Task evidence: ${contract.outcome}`,
    "",
    `- Contract ${contract.contractId} (${contract.status}), type ${contract.type}, risk ${contract.risk.tier}, path ${contract.path}`,
    `- Verification verdict: **${gate.verdict}**${gate.verdict === "degraded" ? ` (${contract.degradedAccepted ? `accepted: ${contract.degradedAccepted.reason}` : "not accepted"})` : ""}`,
    "",
    "## Acceptance criteria",
    ...contract.criteria.map((criterion) => {
      const proof = criterion.checks.map((id) => `${id}=${status.get(id)?.status ?? "missing"}${status.get(id)?.fresh === false ? " (stale)" : ""}`).join(", ");
      return `- ${criterion.id}: ${criterion.text} — ${criterion.waived ? `waived: ${criterion.waived}` : proof || "no check mapped"}`;
    }),
    "",
    "## Checks",
    ...gate.checks.map((check) => `- ${check.id}: ${check.status}${check.fresh === false ? " (stale)" : ""}${check.reason ? ` — ${check.reason}` : ""}`),
    "",
    "## Reviews",
    ...(contract.reviews.length ? contract.reviews.map((review) => `- ${review.scope} review, ${review.kind === "independent" ? "INDEPENDENT" : "SELF-REVIEW"} (${review.reviewer}): ${review.verdict} — ${review.summary}`) : ["- none recorded"]),
    "",
    "## Decisions and assumptions",
    ...contract.decisions.filter((item) => item.status === "accepted").map((item) => `- ${item.id}: ${item.text}`),
    ...contract.assumptions.filter((item) => item.status !== "superseded").map((item) => `- ${item.id} (assumption): ${item.text}`),
    ...contract.assumptions.filter((item) => item.status === "superseded").map((item) => `- ${item.id} (superseded by ${item.supersededBy}): ${item.text}`),
  ];
  return `${lines.join("\n")}\n`;
}

export function validateContract(contract) {
  const errors = [];
  if (!contract || contract.schemaVersion !== SCHEMA_VERSION) errors.push("unsupported or missing schemaVersion");
  if (!contract?.outcome) errors.push("missing outcome");
  if (!STATUSES.includes(contract?.status)) errors.push(`invalid status ${contract?.status}`);
  for (const grant of contract?.authorizedActions ?? []) {
    if (!USER_SOURCES.includes(grant.source)) errors.push(`authorization ${grant.action} has untrusted source ${grant.source}`);
    if (NEVER_GRANTABLE.includes(grant.action)) errors.push(`authorization ${grant.action} is never grantable`);
  }
  const ids = new Set();
  for (const criterion of contract?.criteria ?? []) {
    if (ids.has(criterion.id)) errors.push(`duplicate criterion id ${criterion.id}`);
    ids.add(criterion.id);
  }
  return errors;
}

// ---------------------------------------------------------------------------------------------
// CLI

function parseArgs(argv) {
  const positional = [];
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      positional.push(token);
      continue;
    }
    const key = token.slice(2);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) options[key] = true;
    else {
      options[key] = value;
      index += 1;
    }
  }
  return { positional, options };
}

function readInput(options) {
  const source = options.file;
  if (!source) return {};
  const raw = source === "-" ? readFileSync(0, "utf8") : readFileSync(resolve(source), "utf8");
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("--file must contain a JSON object.");
  return parsed;
}

function compact(contract, root) {
  const limits = limitsFor(root);
  return {
    contractId: contract.contractId,
    status: contract.status,
    type: contract.type,
    outcome: contract.outcome,
    path: contract.path,
    risk: contract.risk,
    gates: contract.gates,
    criteria: contract.criteria.map(({ id, text: body, checks, waived }) => ({ id, text: body, checks, waived })),
    authorizedActions: contract.authorizedActions.map(({ action, source }) => ({ action, source })),
    openQuestions: contract.questions.filter((question) => !question.resolved).map(({ id, text: body, blocking }) => ({ id, text: body, blocking })),
    loop: contract.loop,
    loops: assessLoops(contract, limits),
    blocker: contract.blocker,
  };
}

export function runCli(argv = process.argv.slice(2), cwd = process.cwd()) {
  const [command, ...rest] = argv;
  const { positional, options } = parseArgs(rest);
  const root = findRoot(cwd);
  const print = (value) => console.log(JSON.stringify(value, null, 2));
  switch (command) {
    case "init": {
      const input = { ...readInput(options) };
      for (const key of ["outcome", "scenario", "source", "type", "regressionCheck"]) if (typeof options[key] === "string") input[key] = options[key];
      if (typeof options.authorize === "string") input.authorize = options.authorize;
      input.authorizeSource = typeof options["authorize-source"] === "string" ? options["authorize-source"] : "user-invocation";
      input.autoPr = Boolean(options["auto-pr"]);
      input.force = Boolean(options.force);
      print(compact(initContract(input, cwd), root));
      return 0;
    }
    case "update":
      print(compact(updateFields(readInput(options), cwd), root));
      return 0;
    case "show":
      print(options.compact ? compact(requireContract(root), root) : requireContract(root));
      return 0;
    case "validate": {
      const errors = validateContract(requireContract(root));
      if (errors.length) throw new Error(errors.join("; "));
      print({ valid: true });
      return 0;
    }
    case "authorize":
      print(compact(authorize(positional[0], options.source, cwd), root));
      return 0;
    case "assume":
      if (positional[0] === "add") print(addAssumption({ text: options.text, refs: options.refs }, cwd));
      else if (positional[0] === "supersede") print(supersede("assumption", positional[1], { by: options.by, reason: options.reason }, cwd));
      else throw new Error("Usage: assume add --text <t> [--refs a,b] | assume supersede <id> --by <t> --reason <t>");
      return 0;
    case "decide":
      if (positional[0] === "add") print(addDecision({ text: options.text, refs: options.refs }, cwd));
      else if (positional[0] === "supersede") print(supersede("decision", positional[1], { by: options.by, reason: options.reason }, cwd));
      else throw new Error("Usage: decide add --text <t> | decide supersede <id> --by <t> --reason <t>");
      return 0;
    case "question":
      if (positional[0] === "add") print(addQuestion({ text: options.text, blocking: Boolean(options.blocking) }, cwd));
      else if (positional[0] === "resolve") print(resolveQuestion(positional[1], options.answer, cwd));
      else throw new Error("Usage: question add --text <t> [--blocking] | question resolve <id> [--answer <t>]");
      return 0;
    case "unresolved":
      print({ unresolved: addUnresolved(options.text, cwd) });
      return 0;
    case "correction":
      print(recordCorrection(options.text, cwd));
      return 0;
    case "attempt":
      if (positional[0] === "start") print(startAttempt({ hypothesis: options.hypothesis }, cwd));
      else if (positional[0] === "end") print(endAttempt(positional[1], { outcome: options.outcome, signature: options.signature }, cwd));
      else throw new Error("Usage: attempt start --hypothesis <t> | attempt end <id> --outcome <pass|fail|partial> [--signature <s>]");
      return 0;
    case "loops": {
      const contract = requireContract(root);
      const result = assessLoops(contract, limitsFor(root));
      if (options.checkpoint && result.recommend !== "continue") writeCheckpoint(root, { reason: "loop-limit", blockers: result.triggers.map((item) => item.detail) });
      print(result);
      return 0;
    }
    case "review":
      print(recordReview({ scope: options.scope, kind: options.kind, reviewer: options.reviewer, verdict: options.verdict, summary: options.summary }, cwd));
      return 0;
    case "accept-degraded":
      print(compact(acceptDegraded(options.reason, cwd), root));
      return 0;
    case "waive-regression":
      print(compact(waiveRegression(options.reason, cwd), root));
      return 0;
    case "phase":
      print(compact(setPhase(positional[0], cwd), root));
      return 0;
    case "block":
      print(compact(blockContract(options.reason, cwd), root));
      return 0;
    case "unblock":
      print(compact(unblockContract(cwd), root));
      return 0;
    case "abandon":
      print(compact(abandonContract(options.reason, cwd), root));
      return 0;
    case "complete":
      print(compact(completeContract(cwd), root));
      return 0;
    case "report":
      process.stdout.write(renderReport(root));
      return 0;
    default:
      console.error(`Usage:
  task-contract.mjs init --outcome <t> [--scenario <t>] [--type feature|bugfix|chore|docs|refactor] [--source <ref>] [--file <json|->] [--authorize a,b] [--auto-pr] [--force]
  task-contract.mjs update --file <json|->
  task-contract.mjs show [--compact] | validate | report
  task-contract.mjs authorize <action> --source <user-invocation|user-message>
  task-contract.mjs assume add|supersede ... | decide add|supersede ... | question add|resolve ... | unresolved --text <t>
  task-contract.mjs attempt start|end ... | correction --text <t> | loops [--checkpoint]
  task-contract.mjs review --scope plan|diff --kind independent|self --verdict pass|fail --summary <t> [--reviewer <agent>]
  task-contract.mjs accept-degraded --reason <t> | waive-regression --reason <t> | phase <name>
  task-contract.mjs block --reason <t> | unblock | abandon [--reason <t>] | complete`);
      return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = runCli();
  } catch (error) {
    console.error(`DeliveryIQ contract error: ${error.message}`);
    process.exitCode = error.code === "DELIVERYIQ_GATE_ERROR" ? 2 : error.code === "DELIVERYIQ_REPEATED_HYPOTHESIS" ? 3 : 1;
  }
}
