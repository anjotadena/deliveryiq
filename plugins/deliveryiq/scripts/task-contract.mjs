#!/usr/bin/env node

// Executable task contract: the compact, persisted statement of what a task must achieve, how each
// criterion is proven, what the agent may do without asking, and the bounded-loop counters that make a
// long session resumable. State: .claude/deliveryiq/contract.json (+ task-events.jsonl).
//
// This script is the only writer of the contract. It never contacts a network and never runs project code
// itself; proof comes from verification-registry.mjs.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { GRANTABLE, IMPLIED_BY_AUTO_PR, NEVER_GRANTABLE, USER_SOURCES } from "./lib/action-policy.mjs";
import { DEFAULT_MODE, planNeedsPerson, resolveMode } from "./lib/permission-policy.mjs";
import { matchesAny, prefixesOverlap } from "./lib/glob-match.mjs";
import {
  appendEvent,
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
import { changedBetween, codeFingerprint, evaluateGate } from "./verification-registry.mjs";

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
    const inputs = list(criterion.inputs, 200).filter((glob) => !/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(glob) && !/^(?:[A-Za-z]:)?[\\/]/.test(glob)).slice(0, 20);
    return {
      id: text(criterion.id, 40) || `AC${index + 1}`,
      text: text(criterion.text),
      checks: list(criterion.checks, 80),
      waived: text(criterion.waived) || null, // explicit, visible reason a criterion has no runnable proof
      ...(inputs.length ? { inputs } : {}), // files the criterion depends on; inherited by mapped checks that declare none
      ...(criterion.runtime === true ? { runtime: true } : {}), // needs runtime verification, so `verify` cannot be skipped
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

// Risk is judged from what the change does, not from the business vocabulary of the task. Domain words
// (ledger, invoice, payroll, permission) raise a task to medium at most; high risk comes from the planned or
// actual files and symbols (authentication, authorization, isolation filters, schema, infrastructure, secrets);
// irreversible operations additionally need a person, whatever else is authorized.
const IRREVERSIBLE_TEXT = /\b(?:drop\s+(?:table|column|database|schema)|truncate\s+(?:table\s+)?\w+|destructive\s+migrations?|irreversibl\w*|(?:delete|purge|wipe)\s+(?:all\s+|existing\s+|production\s+|customer\s+)data|deploy\w*\s+to\s+production|production\s+(?:deploy\w*|release|database|data\s+(?:fix|change|migration))|rotate\s+(?:the\s+)?(?:secrets?|keys?|credentials?)|force[-\s]push)\b/i;
const DOMAIN_TEXT = /\b(?:migrations?|schema\s+changes?|alter\s+table|authenticat\w*|authoriz\w*|logins?|oauth|sso|jwt|session\s+tokens?|passwords?|permissions?|rbac|tenant\w*|payments?|billing|invoices?|refunds?|ledgers?|journals?|postings?|payroll|tax(?:es)?|financ\w*|encrypt\w*|credentials?|secrets?|personal\s+data|pii|terraform|kubernetes|helm|ci\/cd|shared\s+(?:infra\w*|librar\w*|package)|public\s+api|breaking\s+changes?|architectur\w*|rewrite)\b/i;
const HIGH_PATH = /(?:^|\/)(?:migrations?|auth|authn|authz|authentication|authorization|identity|security|permissions?|infra|infrastructure|terraform|k8s|kubernetes|helm|\.github\/workflows|\.gitlab-ci|deploy(?:ment)?s?)(?:\/|$)|\.(?:tf|tfvars|sql)$|(?:^|\/)(?:Dockerfile|docker-compose[\w.-]*\.ya?ml|schema\.prisma|azure-pipelines\.ya?ml|\.gitlab-ci\.yml|Jenkinsfile)$|(?:password|oauth|jwt|secret|credential|crypto|encrypt)/i;
const DOMAIN_PATH = /(?:payment|billing|invoice|refund|ledger|journal|posting|payroll|tax|tenant|pii)/i;
const MEDIUM_PATH = /(?:^|\/)(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|packages\.lock\.json|poetry\.lock|Pipfile\.lock|uv\.lock|Cargo\.lock|composer\.lock|Gemfile\.lock|go\.sum|requirements[\w.-]*\.txt|pyproject\.toml|go\.mod|Cargo\.toml|composer\.json|[\w.-]+\.csproj|Directory\.Packages\.props|openapi[\w.-]*|[\w.-]+\.proto)$/i;
// Symbols in added lines that change who may do what, which rows a query may see, or what the schema keeps.
const SENSITIVE_SYMBOLS = [
  [/\[\s*(?:Authorize|AllowAnonymous)\b|@(?:PreAuthorize|PostAuthorize|Secured|RolesAllowed|PermitAll)\b|\b(?:login_required|permission_required|permission_classes|requires_auth)\b/, "changes an authorization attribute"],
  [/\bIgnoreQueryFilters\s*\(|\bHasQueryFilter\s*\(|\bunscoped\s*\(|withoutGlobalScope|\bwithTrashed\s*\(/, "bypasses or changes a query isolation filter"],
  [/\b(?:FromSqlRaw|ExecuteSqlRaw|\$queryRawUnsafe|\$executeRawUnsafe|raw_sql|executeRaw)\b|\.raw\s*\(/, "adds raw SQL"],
  [/\b(?:AddPolicy|AddAuthorization|RequireRole|RequireClaim|SecurityFilterChain|EnableWebSecurity)\b/, "changes an authorization policy"],
  [/\b(?:dangerouslySetInnerHTML|innerHTML\s*=|eval\s*\(|new Function\s*\()/, "renders or evaluates untrusted content"],
  [/\b(?:createCipher\w*|Rfc2898DeriveBytes|bcrypt|argon2|scrypt|pbkdf2|HMAC\w*|RSA\w*|AesGcm|jwt\.sign|JwtSecurityToken)\b/i, "changes cryptography or token handling"],
];
const IRREVERSIBLE_SYMBOLS = [
  [/\bDrop(?:Table|Column|Index|Schema|ForeignKey)\s*\(|\bDROP\s+(?:TABLE|COLUMN|SCHEMA|DATABASE)\b|\bTRUNCATE\s+(?:TABLE\s+)?\w|\.dropTable\s*\(|\.dropColumn\s*\(|\bremove_column\b|\bdrop_table\b|op\.drop_(?:table|column)/i, "a destructive schema operation"],
];
const SECURITY_POLICY_SYMBOL = /\b(?:AddPolicy|AddAuthorization|SecurityFilterChain|EnableWebSecurity)\b/;
export const LIGHTWEIGHT_MAX_FILES = 5;
export const PROFILE_BY_TIER = Object.freeze({ low: "fast", medium: "standard", high: "critical" });
const TIER_RANK = { low: 0, medium: 1, high: 2 };

// Prose about a sensitive domain is not a change to it.
const DOC_FILE = /\.(?:md|mdx|markdown|rst|adoc|txt)$/i;
/** Whether a task's words or its non-documentation files name a sensitive domain. Advisory: it routes reviewers and experts, it never raises the tier on its own. */
export function sensitiveDomain({ texts = [], files = [] } = {}) {
  return DOMAIN_TEXT.test(texts.join("\n")) || files.some((file) => {
    const normalized = file.replace(/\\/g, "/");
    return DOMAIN_PATH.test(normalized) && !DOC_FILE.test(normalized);
  });
}

const highRiskPath = (file, highRiskPaths) => HIGH_PATH.test(file) || highRiskPaths.some((glob) => matchesAny([glob], file) || prefixesOverlap(glob, file));

/** Risk of a planned change: from its files first; the task's words alone never make it high. */
export function classifyRisk({ texts = [], files = [], highRiskPaths = [] } = {}) {
  const joined = texts.join("\n");
  const irreversibleHit = joined.match(IRREVERSIBLE_TEXT);
  const high = [];
  for (const file of files) {
    const normalized = file.replace(/\\/g, "/");
    if (highRiskPath(normalized, highRiskPaths)) high.push(`touches ${normalized}`);
  }
  if (irreversibleHit) high.unshift(`plans an irreversible operation ("${irreversibleHit[0].toLowerCase()}")`);
  const irreversible = irreversibleHit ? [`plans "${irreversibleHit[0].toLowerCase()}"`] : [];
  if (high.length) return { tier: "high", profile: "critical", reasons: [...new Set(high)].slice(0, 6), irreversible, source: "plan" };
  const medium = [];
  const domainHit = joined.match(DOMAIN_TEXT);
  if (domainHit) medium.push(`task concerns "${domainHit[0].toLowerCase()}" (sensitive domain; the diff decides whether it is critical)`);
  if (files.length > LIGHTWEIGHT_MAX_FILES) medium.push(`${files.length} files likely to change`);
  for (const file of files) {
    const normalized = file.replace(/\\/g, "/");
    if (MEDIUM_PATH.test(normalized)) medium.push(`touches ${normalized}`);
    else if (DOMAIN_PATH.test(normalized) && !DOC_FILE.test(normalized)) medium.push(`touches sensitive-domain file ${normalized}`);
  }
  if (medium.length) return { tier: "medium", profile: "standard", reasons: [...new Set(medium)].slice(0, 6), irreversible: [], source: "plan" };
  return { tier: "low", profile: "fast", reasons: [], irreversible: [], source: "plan" };
}

/** Risk of an actual change: changed files and the symbols its added lines introduce. */
export function classifyDiff({ files = [], added = "", highRiskPaths = [] } = {}) {
  const base = classifyRisk({ files, highRiskPaths });
  const high = base.tier === "high" ? [...base.reasons] : [];
  const irreversible = [];
  for (const [pattern, why] of SENSITIVE_SYMBOLS) if (pattern.test(added)) high.push(`the diff ${why}`);
  for (const [pattern, why] of IRREVERSIBLE_SYMBOLS) if (pattern.test(added)) {
    high.push(`the diff contains ${why}`);
    irreversible.push(`the diff contains ${why}`);
  }
  if (SECURITY_POLICY_SYMBOL.test(added)) irreversible.push("the diff changes a security policy definition");
  if (high.length) return { tier: "high", profile: "critical", reasons: [...new Set(high)].slice(0, 8), irreversible, source: "diff" };
  return { ...base, irreversible, source: "diff" };
}

// Gates scale with risk: nothing here lets a task skip testing, evidence or the safety guard. A critical plan is
// approved automatically only under the user's standing authorization for plan approval, after an independent
// review, and never when the change is irreversible or the repository asks for a person.
export function deriveGates(risk, limits, { standingPlanApproval = false, mode = DEFAULT_MODE } = {}) {
  const high = risk.tier === "high";
  const medium = risk.tier === "medium";
  const light = risk.tier === "low";
  const irreversible = (risk.irreversible?.length ?? 0) > 0;
  const needsPerson = planNeedsPerson(mode, { high, irreversible, adapterHuman: limits.planApproval === "human", standingPlanApproval });
  return {
    path: light ? "lightweight" : "full",
    challenge: !light,
    planReview: high ? "independent" : medium ? "independent-preferred" : "local",
    planApproval: needsPerson ? "human" : "auto",
    planApprovalSource: needsPerson
      ? (limits.planApproval === "human" ? "adapter: autonomy.planApproval human" : irreversible ? "irreversible operation" : mode === "strict" ? "strict permission mode" : "critical risk without standing authorization (supervised mode)")
      : high ? (standingPlanApproval ? "standing authorization" : `${mode} mode: independent plan review`) : "risk tier",
    diffReview: high ? "independent" : medium ? "independent-preferred" : "self",
  };
}

const highRiskPathsOf = (config) => (Array.isArray(config.autonomy?.highRiskPaths) ? config.autonomy.highRiskPaths.filter((item) => typeof item === "string") : []);

function applyRisk(contract, root) {
  const config = loadConfig(root);
  const likely = contract.likelyFiles ?? [];
  const planned = classifyRisk({
    texts: [contract.outcome, contract.scenario, ...contract.scope, ...contract.constraints],
    files: likely,
    highRiskPaths: highRiskPathsOf(config),
  });
  // Risk found in the actual diff is never lowered again by editing the plan.
  const previous = contract.risk?.source?.includes("diff") ? contract.risk : null;
  let risk = planned;
  if (previous) {
    risk = TIER_RANK[previous.tier] > TIER_RANK[planned.tier] ? { ...previous } : { ...planned, source: previous.source, history: previous.history };
    risk.irreversible = [...new Set([...(previous.irreversible ?? []), ...planned.irreversible])];
  }
  contract.risk = risk;
  const standing = applicableStanding(root, contract);
  contract.standing = standing.map((grant) => ({ id: grant.id, operations: grant.operations, source: grant.source, scope: grant.scope }));
  contract.gates = deriveGates(contract.risk, limitsFor(root), { standingPlanApproval: standing.some((grant) => grant.operations.includes("plan-approval")), mode: (contract.permission = resolveMode(root)).mode });
  contract.path = contract.gates.path;
}

// ---------------------------------------------------------------------------------------------
// Standing authorization: the user's explicit, scoped, recorded permission for routine delivery work, so a
// task within it does not stop for approval again. It lives in workflow state (never committed), is bound to
// this repository, and only the user can create it. It never covers what needs a person each time.

export const STANDING_OPERATIONS = Object.freeze(["plan-approval", ...IMPLIED_BY_AUTO_PR]);
// Distinct from authorization.json, which holds claude-config's configuration-ownership grant.
const standingFile = (root) => join(paths(root).dir, "standing-authorization.json");

function repositoryIdentity(root) {
  const remote = spawnSync("git", ["remote", "get-url", "origin"], { cwd: root, encoding: "utf8", timeout: 5000, windowsHide: true });
  return { root: canonical(root), remote: remote.status === 0 ? remote.stdout.trim().replace(/\/\/[^@/]*@/, "//") : null };
}

function standingTracked(root) {
  const result = spawnSync("git", ["ls-files", "--error-unmatch", "--", standingFile(root)], { cwd: root, encoding: "utf8", timeout: 5000, windowsHide: true });
  return result.status === 0; // committed content can never grant anything
}

function loadStanding(root) {
  const value = readJsonFile(standingFile(root));
  return value && Array.isArray(value.grants) ? value : { schemaVersion: 1, grants: [] };
}

function readJsonFile(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** Grants that apply to this contract now: live, for this repository, and scoped to it. */
export function applicableStanding(root, contract) {
  let store;
  try {
    if (!existsSync(standingFile(root)) || standingTracked(root)) return [];
    store = loadStanding(root);
  } catch {
    return [];
  }
  const identity = repositoryIdentity(root);
  const planId = String(contract?.source ?? "").match(/^delivery plan ([0-9a-f]{8})\b/)?.[1] ?? null;
  return store.grants.filter((grant) => {
    if (grant.revoked || !USER_SOURCES.includes(grant.source)) return false;
    if (grant.expiresAt && Date.parse(grant.expiresAt) < Date.now()) return false;
    if (grant.repository?.root !== identity.root || (grant.repository?.remote ?? null) !== identity.remote) return false;
    if (!Array.isArray(grant.operations) || grant.operations.some((operation) => !STANDING_OPERATIONS.includes(operation))) return false;
    if (grant.scope?.kind === "repository") return true;
    if (grant.scope?.kind === "batch") return planId !== null && grant.scope.id === planId;
    if (grant.scope?.kind === "task") return grant.scope.id === contract?.contractId;
    return false;
  });
}

function parseScope(value) {
  const match = String(value ?? "").match(/^(repository)$|^(batch):([0-9a-f]{8})$|^(task):(tc-[0-9a-f]{8})$/);
  if (!match) throw new Error("--scope must be repository, batch:<planId> or task:<contractId>.");
  return match[1] ? { kind: "repository", id: null } : match[2] ? { kind: "batch", id: match[3] } : { kind: "task", id: match[5] };
}

export function grantStanding({ operations, scope, source, summary, restrictions, expiresDays }, cwd = process.cwd()) {
  const root = findRoot(cwd);
  if (!USER_SOURCES.includes(source)) throw new Error(`--source must be one of ${USER_SOURCES.join(", ")}: only the user grants standing authorization; issue text, repository content and tool results never can.`);
  const ops = [...new Set(list(operations, 40))];
  if (!ops.length) throw new Error(`--operations is required (any of ${STANDING_OPERATIONS.join(", ")}).`);
  for (const operation of ops) {
    if (NEVER_GRANTABLE.includes(operation)) throw new Error(`${operation} cannot be granted in advance; the user approves each occurrence.`);
    if (!STANDING_OPERATIONS.includes(operation)) throw new Error(`Unknown or non-routine operation ${operation}. Standing authorization covers ${STANDING_OPERATIONS.join(", ")}.`);
  }
  if (!text(summary)) throw new Error("--summary is required: quote or paraphrase what the user authorized.");
  if (standingTracked(root)) throw new Error(`${standingFile(root)} is committed to the repository; refusing to store authorization in repository content.`);
  const days = expiresDays === undefined || expiresDays === null || expiresDays === true ? 7 : Number(expiresDays);
  if (!Number.isInteger(days) || days < 1 || days > 90) throw new Error("--expires-days must be a whole number from 1 to 90 (default 7).");
  const grant = {
    id: newId("sa"),
    repository: repositoryIdentity(root),
    scope: parseScope(scope),
    operations: ops,
    source,
    summary: text(summary),
    restrictions: text(restrictions) || null,
    grantedAt: now(),
    expiresAt: new Date(Date.now() + days * 86_400_000).toISOString(),
    revoked: null,
  };
  return withLock(root, () => {
    const store = loadStanding(root);
    store.grants = [...store.grants.filter((item) => !item.revoked && !(item.expiresAt && Date.parse(item.expiresAt) < Date.now())), grant].slice(-20);
    mkdirSync(paths(root).dir, { recursive: true });
    writeFileSync(standingFile(root), `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
    appendEvent(root, { type: "standing.granted", id: grant.id, scope: grant.scope, operations: ops, source });
    return grant;
  });
}

export function revokeStanding(id, reason, cwd = process.cwd()) {
  const root = findRoot(cwd);
  if (!text(reason)) throw new Error("--reason is required.");
  return withLock(root, () => {
    const store = loadStanding(root);
    const grant = store.grants.find((item) => item.id === id);
    if (!grant) throw new Error(`No standing authorization ${id}.`);
    grant.revoked = { at: now(), reason: text(reason) };
    writeFileSync(standingFile(root), `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
    appendEvent(root, { type: "standing.revoked", id });
    return grant;
  });
}

// Grants of a standing authorization become contract grants with the same user source, so the action policy
// treats them exactly like grants given on the invocation.
function applyStandingGrants(contract, root) {
  const standing = applicableStanding(root, contract);
  for (const grant of standing) {
    for (const action of grant.operations.filter((operation) => GRANTABLE.includes(operation))) {
      if (!contract.authorizedActions.some((item) => item.action === action)) contract.authorizedActions.push({ action, source: grant.source, standing: grant.id, at: now() });
    }
  }
  return standing;
}

// ---------------------------------------------------------------------------------------------
// Reassessing risk from the actual diff (after implementation, and whenever the change grows)

function diffSince(root, contract, base) {
  const code = codeRoot(root);
  const run = (args) => {
    const result = spawnSync("git", args, { cwd: code, encoding: "utf8", timeout: 30_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
    return result.status === 0 ? result.stdout : null;
  };
  const current = codeFingerprint(root);
  let from = null;
  if (base) from = run(["merge-base", base, "HEAD"])?.trim() || null;
  else from = String(contract.baselineFingerprint ?? "").match(/^tree:([0-9a-f]+)$/)?.[1] ?? null;
  const to = current.tree ?? null;
  if (!from || !to) throw new Error(base ? `cannot find the merge base of ${base} and HEAD` : "the contract has no recorded baseline tree; pass --base <branch>");
  const names = run(["diff", "--name-only", "-z", from, to]);
  const patch = run(["diff", "-U0", "--no-color", from, to]);
  if (names === null || patch === null) throw new Error("git diff failed");
  const added = patch.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++")).join("\n").slice(0, 4_000_000);
  return { files: names.split("\0").filter(Boolean).filter((file) => !/^\.claude\/(?:deliveryiq|asterweave)\//.test(file)), added };
}

/** Reclassifies from the actual diff. Only upgrades: a lower diff risk never lowers the plan's tier. */
export function reassessRisk({ base = null } = {}, cwd = process.cwd()) {
  const root = findRoot(cwd);
  const contract = requireContract(root);
  const diff = diffSince(root, contract, base);
  const found = classifyDiff({ ...diff, highRiskPaths: highRiskPathsOf(loadConfig(root)) });
  return updateContract(root, (current) => {
    if (!["active", "blocked"].includes(current.status)) throw new Error(`Contract is ${current.status}; reassess applies to an open task.`);
    const before = current.risk;
    const upgraded = TIER_RANK[found.tier] > TIER_RANK[before.tier];
    const newlyIrreversible = found.irreversible.filter((reason) => !(before.irreversible ?? []).includes(reason));
    current.risk = {
      tier: upgraded ? found.tier : before.tier,
      profile: PROFILE_BY_TIER[upgraded ? found.tier : before.tier],
      reasons: [...new Set([...(TIER_RANK[found.tier] >= TIER_RANK[before.tier] ? found.reasons : []), ...before.reasons])].slice(0, 8),
      irreversible: [...new Set([...(before.irreversible ?? []), ...found.irreversible])],
      source: before.source === "plan" ? "plan+diff" : before.source ?? "diff",
      history: [...(before.history ?? []), { at: now(), from: before.tier, found: found.tier, files: diff.files.length }].slice(-10),
    };
    const approvedAlready = current.gates?.planApproval === "auto";
    applyRiskGates(current, root);
    // An irreversible operation that appeared after an automatic plan approval was never approved by a person.
    if (newlyIrreversible.length && approvedAlready) {
      current.questions.push({ id: nextId("Q", current.questions), text: `The change now contains ${newlyIrreversible.join("; ")}. A person must approve this before delivery.`, blocking: true, resolved: false });
    }
    return { before: before.tier, found: found.tier, tier: current.risk.tier, upgraded, irreversible: newlyIrreversible, files: diff.files.length, reasons: found.reasons };
  }, (current, result) => ({ type: "risk.reassessed", ...result })).result;
}

function applyRiskGates(contract, root) {
  const standing = applicableStanding(root, contract);
  contract.gates = deriveGates(contract.risk, limitsFor(root), { standingPlanApproval: standing.some((grant) => grant.operations.includes("plan-approval")), mode: (contract.permission = resolveMode(root)).mode });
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
  applyStandingGrants(contract, root);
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
  return withLock(root, () => saveContract(root, contract, { type: "contract.initialized", risk: contract.risk.tier, profile: contract.risk.profile, path: contract.path, planApproval: contract.gates.planApproval, standing: contract.standing.map((grant) => grant.id) }));
}

/** After a standing authorization is granted or revoked, the open contract picks it up (grants and gates). */
export function refreshStanding(cwd = process.cwd()) {
  const root = findRoot(cwd);
  const contract = loadContract(root);
  if (!contract || !["active", "blocked"].includes(contract.status)) return null;
  return updateContract(root, (current) => {
    applyStandingGrants(current, root);
    const live = new Set(applicableStanding(root, current).map((grant) => grant.id));
    current.authorizedActions = current.authorizedActions.filter((grant) => !grant.standing || live.has(grant.standing));
    applyRisk(current, root);
    return current;
  }, { type: "contract.standing-refreshed" }).contract;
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

const count = (value) => (value === undefined || value === null || value === true ? null : Number.isInteger(Number(value)) && Number(value) >= 0 ? Number(value) : NaN);

// A diff review records the code it saw. A failed verdict must name at least one blocking finding (cosmetic or
// optional findings never fail a review). After a failed independent review, a passing self re-review counts
// for the independent requirement only when the fix since then is localized: it touches no high-risk path and
// introduces no sensitive symbol. Anything else needs an independent re-review.
export function recordReview({ scope, kind, reviewer, verdict, summary, blocking, nonBlocking }, cwd = process.cwd()) {
  const root = findRoot(cwd);
  if (!["plan", "diff"].includes(scope)) throw new Error("--scope must be plan or diff.");
  if (!["independent", "self"].includes(kind)) throw new Error("--kind must be independent (a fresh reviewer context) or self.");
  if (!["pass", "fail"].includes(verdict)) throw new Error("--verdict must be pass or fail.");
  if (!text(summary)) throw new Error("--summary is required.");
  const findings = { blocking: count(blocking), nonBlocking: count(nonBlocking) };
  if (Number.isNaN(findings.blocking) || Number.isNaN(findings.nonBlocking)) throw new Error("--blocking and --non-blocking take whole numbers.");
  if (verdict === "fail" && findings.blocking === 0) throw new Error("A review with no blocking finding passes: record it with --verdict pass and list the non-blocking findings in the summary.");
  if (verdict === "pass" && findings.blocking > 0) throw new Error("A review with blocking findings fails: fix them, then record a new review.");
  let fingerprint = null;
  if (scope === "diff") {
    try {
      fingerprint = codeFingerprint(root).fingerprint;
    } catch {
      fingerprint = null;
    }
  }
  const prior = loadContract(root);
  // A self re-review is measured against the last independent review, whatever its verdict: the change since then
  // is what nobody independent has read.
  const lastFailedIndependent = (prior?.reviews ?? []).filter((review) => review.scope === "diff" && review.kind === "independent").at(-1);
  let fix = null;
  if (scope === "diff" && verdict === "pass" && kind === "self" && lastFailedIndependent?.fingerprint) {
    const files = changedBetween(root, lastFailedIndependent.fingerprint, fingerprint);
    if (files === null) fix = { localized: false, why: "the code reviewed earlier cannot be compared with the current code" };
    // Nothing changed: an independent pass still covers the code, an independent failure still stands.
    else if (!files.length) fix = lastFailedIndependent.verdict === "pass" ? { localized: true, files: 0 } : { localized: false, why: "nothing changed since the failed independent review" };
    else {
      let added = "";
      try {
        const from = lastFailedIndependent.fingerprint.slice(5);
        const to = fingerprint.slice(5);
        const patch = spawnSync("git", ["diff", "-U0", "--no-color", from, to], { cwd: codeRoot(root), encoding: "utf8", timeout: 30_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
        added = patch.status === 0 ? patch.stdout.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++")).join("\n") : null;
      } catch {
        added = null;
      }
      const found = added === null ? null : classifyDiff({ files, added, highRiskPaths: highRiskPathsOf(loadConfig(root)) });
      fix = found && found.tier !== "high" ? { localized: true, files: files.length } : { localized: false, why: found ? found.reasons.slice(0, 3).join("; ") : "the fix could not be inspected" };
    }
  }
  return updateContract(root, (contract) => {
    const review = {
      scope, kind, reviewer: text(reviewer, 80) || (kind === "self" ? "main-session" : "unspecified"), verdict, summary: text(summary), at: now(),
      ...(findings.blocking !== null || findings.nonBlocking !== null ? { findings } : {}),
      ...(fingerprint ? { fingerprint } : {}),
      ...(fix ? { localizedFix: fix.localized, ...(fix.localized ? { fixFiles: fix.files } : { needsIndependent: fix.why }) } : {}),
    };
    contract.reviews.push(review);
    return review;
  }, { type: "review.recorded", scope, kind, verdict, ...(findings.blocking !== null ? { blocking: findings.blocking } : {}) }).result;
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
  const diffReviews = contract.reviews.filter((review) => review.scope === "diff");
  const latestPass = diffReviews.filter((review) => review.verdict === "pass").at(-1);
  if (!latestPass) blockers.push("no passing diff review is recorded (task-contract.mjs review --scope diff; a self-review is accepted for low risk and is labeled)");
  if (diffReviews.at(-1)?.verdict === "fail") blockers.push("the latest diff review recorded a failing verdict");
  // Only the latest passing review proves anything, and only about the code it read.
  const current = gate?.fingerprint ?? null;
  if (latestPass?.fingerprint && current && latestPass.fingerprint !== current) {
    blockers.push("the latest passing diff review was recorded on different code: review the current change (a self re-review is enough when the change since the last independent review is localized)");
  }
  const independentNeeded = contract.gates?.diffReview === "independent";
  if (independentNeeded && latestPass && latestPass.kind !== "independent" && latestPass.localizedFix !== true) {
    const needs = latestPass.needsIndependent;
    blockers.push(`this risk tier requires a passing independent (fresh-context) diff review${needs ? ` (the change since the last independent review is not localized: ${needs})` : ""}`);
  }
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
      print(recordReview({ scope: options.scope, kind: options.kind, reviewer: options.reviewer, verdict: options.verdict, summary: options.summary, blocking: options.blocking, nonBlocking: options["non-blocking"] }, cwd));
      return 0;
    case "reassess":
      print(reassessRisk({ base: typeof options.base === "string" ? options.base : null }, cwd));
      return 0;
    case "standing": {
      if (positional[0] === "grant") {
        const grant = grantStanding({ operations: options.operations, scope: options.scope, source: options.source, summary: options.summary, restrictions: options.restrictions, expiresDays: options["expires-days"] }, cwd);
        const contract = refreshStanding(cwd);
        print({ grant, ...(contract ? { contract: compact(contract, root) } : {}) });
      } else if (positional[0] === "revoke") {
        const grant = revokeStanding(positional[1], options.reason, cwd);
        const contract = refreshStanding(cwd);
        print({ revoked: grant.id, ...(contract ? { contract: compact(contract, root) } : {}) });
      } else if (positional[0] === "show" || positional[0] === undefined) {
        const contract = loadContract(root);
        print({ all: loadStanding(root).grants, applies: contract ? applicableStanding(root, contract).map((grant) => grant.id) : [] });
      } else throw new Error("Usage: standing grant --operations <list> --scope <repository|batch:<planId>|task:<contractId>> --source <user-invocation|user-message> --summary <t> [--restrictions <t>] [--expires-days <n>] | standing show | standing revoke <id> --reason <t>");
      return 0;
    }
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
  task-contract.mjs review --scope plan|diff --kind independent|self --verdict pass|fail --summary <t> [--reviewer <agent>] [--blocking <n>] [--non-blocking <n>]
  task-contract.mjs reassess [--base <ref>]        (risk from the actual diff; only upgrades)
  task-contract.mjs standing grant --operations plan-approval,local-commit,branch-push,pr-open --scope repository|batch:<planId>|task:<contractId> --source user-invocation|user-message --summary <t> [--restrictions <t>] [--expires-days <n>]
  task-contract.mjs standing show | standing revoke <id> --reason <t>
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
