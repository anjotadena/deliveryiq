// Documentation intelligence for doc-coauthoring. Deterministic and pure where possible: the same
// request and repository give the same classification, so a documentation task can be sized without a
// model call and the sizing can be tested. Everything here is a heuristic starting point the skill may
// override with evidence; none of it is a verdict about the business or the product.
//
//   classifyDocRequest  request text -> operation, document type, audience, risk tier, review budget
//   findDocs            bounded inventory of existing documentation (path + first heading)
//   assessImpact        changed files -> does documentation need to change, and which documents
//   checkDoc            one document -> broken links, unverifiable source paths, secrets/PII, diagram syntax

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";

import { redactText } from "../handoff-state.mjs";
import { classifyRisk } from "../task-contract.mjs";
import { meaningful } from "./domains.mjs";

// ---------------------------------------------------------------------------------------------
// Document types. `family` decides the default reviewer; `audience` is the default reader.
// Patterns are matched against the request, most specific first.

export const DOC_TYPES = [
  { type: "disaster-recovery", family: "operational", audience: "operations", pattern: /\b(?:disaster recovery|dr plan|business continuity|backup and restore)\b/i },
  { type: "incident-response", family: "operational", audience: "operations", pattern: /\b(?:incident response|incident procedure|breach response|on-?call procedure)\b/i },
  { type: "security-architecture", family: "technical", audience: "security", pattern: /\b(?:security architecture|threat model|security design|security procedure)\b/i },
  { type: "compliance", family: "business", audience: "compliance", pattern: /\b(?:compliance|regulatory|regulation|gdpr|hipaa|sox|pci|iso ?27001|soc ?2|audit evidence)\b/i },
  { type: "adr", family: "technical", audience: "architects", pattern: /\b(?:adr|architecture decision|decision record)\b/i },
  { type: "architecture", family: "technical", audience: "architects", pattern: /\b(?:architecture|system design|technical design|c4)\b/i },
  { type: "prd", family: "business", audience: "product", pattern: /\b(?:prd|product requirements?)\b/i },
  { type: "brd", family: "business", audience: "business", pattern: /\b(?:brd|business requirements?)\b/i },
  { type: "srs", family: "technical", audience: "developers", pattern: /\b(?:srs|software requirements? spec\w*|functional spec\w*)\b/i },
  { type: "api-reference", family: "technical", audience: "developers", pattern: /\b(?:api (?:reference|docs?|documentation)|endpoints?|openapi|graphql schema)\b/i },
  { type: "database", family: "technical", audience: "developers", pattern: /\b(?:database|data model|schema|erd|entity relationship)\b/i },
  { type: "integration-guide", family: "technical", audience: "developers", pattern: /\b(?:integration guide|integrat\w+ with|webhooks?|sdk guide)\b/i },
  { type: "onboarding", family: "technical", audience: "developers", pattern: /\b(?:onboarding|getting started|contributor guide|new developers?)\b/i },
  { type: "deployment-guide", family: "operational", audience: "operations", pattern: /\b(?:deploy\w*|release process|installation guide|install guide)\b/i },
  { type: "infrastructure", family: "technical", audience: "operations", pattern: /\b(?:infrastructure|iac|terraform|kubernetes|cloud setup)\b/i },
  { type: "runbook", family: "operational", audience: "operations", pattern: /\b(?:runbook|playbook|operational procedure)\b/i },
  { type: "sop", family: "operational", audience: "end-users", pattern: /\b(?:sop|standard operating procedure)\b/i },
  { type: "troubleshooting", family: "operational", audience: "operations", pattern: /\b(?:troubleshoot\w*|faq|known issues)\b/i },
  { type: "release-notes", family: "product", audience: "end-users", pattern: /\b(?:release notes?|changelog|what'?s new)\b/i },
  { type: "user-manual", family: "product", audience: "end-users", pattern: /\b(?:user (?:manual|guide)|how-?to|help (?:center|article))\b/i },
  { type: "business-workflow", family: "business", audience: "business", pattern: /\b(?:business (?:process|workflow)|workflow documentation|process flow)\b/i },
  { type: "proposal", family: "business", audience: "executives", pattern: /\b(?:proposal|pitch|business case)\b/i },
  { type: "feature-catalog", family: "product", audience: "clients", pattern: /\b(?:feature (?:catalog|list|matrix)|module (?:catalog|overview)|capabilit(?:y|ies) (?:list|matrix))\b/i },
  { type: "product-overview", family: "product", audience: "clients", pattern: /\b(?:product (?:documentation|overview|docs?)|client-facing|for (?:our )?clients|customer-facing|modules? for)\b/i },
  { type: "readme", family: "technical", audience: "developers", pattern: /\breadme\b/i },
];

const AUDIENCES = [
  ["executives", /\b(?:executives?|leadership|board|c-level|stakeholders?)\b/i],
  ["clients", /\b(?:clients?|customers?|buyers?|prospects?|client-facing|customer-facing)\b/i],
  ["end-users", /\b(?:end[- ]users?|employees?|staff|operators?|cashiers?|nurses?)\b/i],
  ["product", /\b(?:product (?:owners?|managers?)|po\b)\b/i],
  ["business", /\b(?:business (?:owners?|analysts?|users?))\b/i],
  ["architects", /\b(?:architects?)\b/i],
  ["qa", /\b(?:qa|testers?|quality assurance)\b/i],
  ["operations", /\b(?:ops|operations|sre|devops|on-?call|support engineers?)\b/i],
  ["security", /\b(?:security team|security engineers?|auditors?)\b/i],
  ["compliance", /\b(?:compliance team|compliance officers?|regulators?)\b/i],
  ["developers", /\b(?:developers?|engineers?|contributors?|onboarding)\b/i],
];
const EXTERNAL_AUDIENCES = new Set(["clients", "end-users", "executives"]);

const OPERATIONS = [
  ["audit", /^\s*audit\b|\b(?:audit|gaps?|outdated|stale|inaccura\w*|out of date|accuracy check)\b/i],
  ["update", /^\s*update\b|\b(?:update|synchroni[sz]e|sync|refresh|correct(?:ion)?|fix(?:es)?|bring .* up to date)\b/i],
  ["consolidate", /\b(?:consolidat\w*|merge (?:the )?docs|deduplicat\w*|duplicate docs?)\b/i],
  ["refactor", /\b(?:refactor|restructur\w*|reorgani[sz]\w*|rewrite)\b/i],
  ["validate", /^\s*validate\b|\b(?:check (?:the )?links|validate (?:the )?docs?)\b/i],
];
// Leading shorthand modes: `/deliveryiq:doc-coauthoring architecture ...`
const MODES = { product: "product-overview", architecture: "architecture", onboarding: "onboarding" };

const TRIVIAL = /\b(?:typos?|spelling|grammar|formatting|format|broken links?|wording|punctuation|whitespace|badge|(?:simple|small|minor|quick)\s+(?:[\w-]+\s+)?(?:fix|correction|update|change|edit))\b/i;
const CRITICAL = /\b(?:regulat\w*|compliance|gdpr|hipaa|sox|pci|iso ?27001|soc ?2|disaster recovery|incident response|breach|security procedures?|legal|statutory)\b/i;
const HIGH_EXTRA = /\b(?:tenant isolation|multi-?tenan\w*|accounting|tax(?:es)?|payroll|salar\w*|pension|retention polic\w*|data protection|personal data|pii|access control)\b/i;
const CRITICAL_TYPES = new Set(["disaster-recovery", "incident-response", "security-architecture", "compliance"]);
const HIGH_TYPES = new Set(["architecture", "adr", "database", "infrastructure"]);
const READER_TYPES = new Set(["user-manual", "sop", "onboarding", "runbook", "deployment-guide", "troubleshooting", "product-overview", "feature-catalog", "integration-guide", "incident-response", "disaster-recovery"]);

// Review budget per risk tier: the bounded-collaboration rules from adaptive delivery, applied to prose.
export const REVIEW_BUDGET = {
  low: { cycles: 0, reviewers: "none", readerValidation: false, humanApproval: "none" },
  medium: { cycles: 1, reviewers: "one targeted", readerValidation: "when the reader is not the author's peer", humanApproval: "none" },
  high: { cycles: 2, reviewers: "targeted technical and/or domain", readerValidation: true, humanApproval: "only for claims the repository cannot establish" },
  critical: { cycles: 2, reviewers: "independent, plus security", readerValidation: true, humanApproval: "required before publishing regulatory, legal or security-procedure claims" },
};

const TIERS = ["low", "medium", "high", "critical"];
const raise = (tier, floor) => (TIERS.indexOf(floor) > TIERS.indexOf(tier) ? floor : tier);

/**
 * Size a documentation request. Pure.
 * @param {{ request: string, domains?: Array<{ domain: string, recommendation?: string, coveredBy?: any[] }>, docs?: Array<{ path: string, title: string }> }} input
 */
export function classifyDocRequest({ request, domains = [], docs = [] }) {
  const text = String(request ?? "").trim();
  if (!text) throw new Error("a documentation request is required");
  const lead = text.split(/\s+/)[0].toLowerCase();

  const operation = OPERATIONS.find(([, pattern]) => pattern.test(text))?.[0] ?? "create";
  const matchedType = MODES[lead] ? DOC_TYPES.find((entry) => entry.type === MODES[lead]) : DOC_TYPES.find((entry) => entry.pattern.test(text));
  const docType = matchedType ?? (/\b(?:comprehensive|complete|full)\b.*\bdocumentation\b/i.test(text)
    ? { type: "documentation-set", family: "mixed", audience: "developers" }
    : { type: "general", family: "technical", audience: "developers" });
  const audience = AUDIENCES.find(([, pattern]) => pattern.test(text))?.[0] ?? docType.audience;
  const publication = EXTERNAL_AUDIENCES.has(audience) || /\b(?:public|publish\w*|external|website)\b/i.test(text) ? "external" : "internal";

  const words = new Set(meaningful(text));
  const relevantDomains = domains.filter((entry) => words.has(entry.domain));

  // Risk: the subject matter and the reader decide it, not the length of the document.
  const reasons = [];
  let tier = "low";
  const critical = text.match(CRITICAL);
  if (CRITICAL_TYPES.has(docType.type) || critical) {
    tier = "critical";
    reasons.push(critical ? `subject: "${critical[0].toLowerCase()}"` : `document type ${docType.type}`);
  } else {
    const code = classifyRisk({ texts: [text] });
    const extra = text.match(HIGH_EXTRA);
    if (code.tier === "high" || extra || HIGH_TYPES.has(docType.type)) {
      tier = "high";
      reasons.push(extra ? `subject: "${extra[0].toLowerCase()}"` : code.reasons[0] ?? `document type ${docType.type}`);
    } else if (operation !== "update" || !TRIVIAL.test(text)) {
      tier = TRIVIAL.test(text) || docType.type === "release-notes" ? "low" : "medium";
      if (tier === "medium") reasons.push(operation === "audit" ? "accuracy audit against the implementation" : `new or substantive ${docType.type} content`);
    }
  }
  // A small wording fix stays small even in a sensitive area; the edit, not the topic, carries the risk.
  if (TRIVIAL.test(text) && operation !== "create" && tier !== "critical") {
    tier = "low";
    reasons.splice(0, reasons.length, "mechanical correction: meaning does not change");
  }
  if (publication === "external" && tier === "low" && operation === "create") {
    tier = raise(tier, "medium");
    reasons.push("published to readers outside the team");
  }
  if (docType.type === "documentation-set") {
    tier = raise(tier, "medium");
    reasons.push("multi-document set");
  }

  const reviewers = [];
  const add = (capability, why) => reviewers.push({ capability, why });
  const business = docType.family === "business" || docType.family === "product";
  if (tier === "medium") {
    // One targeted reviewer: the domain when one is in scope, otherwise whoever can judge this kind of document.
    if (relevantDomains.length) add("business-validation", `domain${relevantDomains.length > 1 ? "s" : ""} ${relevantDomains.map((entry) => entry.domain).join(", ")}: business rules, terminology and workflows`);
    else if (business) add("business-validation", "scope, business rules and terminology for a business audience");
    else add("architecture-analysis", "technical accuracy against the implementation");
  } else if (tier !== "low") {
    if (relevantDomains.length || business || HIGH_EXTRA.test(text)) {
      const subject = relevantDomains.length ? `domain${relevantDomains.length > 1 ? "s" : ""} ${relevantDomains.map((entry) => entry.domain).join(", ")}` : "the business subject named in the request";
      add("business-validation", `${subject}: business rules, terminology, workflows and unsupported claims`);
    }
    if (!business || /\b(?:module|system|integration|api|data)\b/i.test(text)) add("architecture-analysis", "technical accuracy against the implementation");
    if (tier === "critical" || /\b(?:security|auth\w*|permission\w*|access control|secret\w*|tenant)\b/i.test(text)) add("security-review", "security and privacy exposure of what the document discloses");
  }

  const needles = new Set([...words, ...meaningful(docType.type)]);
  const existing = docs
    .map((doc) => ({ ...doc, overlap: meaningful(`${doc.path} ${doc.title}`).filter((word) => needles.has(word)).length }))
    .filter((doc) => doc.overlap > 0)
    .sort((a, b) => b.overlap - a.overlap || a.path.localeCompare(b.path))
    .slice(0, 5)
    .map(({ path, title, overlap }) => ({ path, title, overlap }));

  const budget = REVIEW_BUDGET[tier];
  return {
    operation,
    documentType: docType.type,
    family: docType.family,
    audience,
    publication,
    risk: { tier, reasons: [...new Set(reasons)] },
    domains: relevantDomains.map((entry) => ({ domain: entry.domain, recommendation: entry.recommendation ?? "consult", coveredBy: (entry.coveredBy ?? []).map((expert) => expert.name) })),
    reviewers,
    budget,
    phases: {
      discover: "always (bounded: only the modules and documents in scope)",
      plan: tier === "low" ? "skip: direct edit" : "outline, evidence list, create-vs-update decision",
      draft: "always",
      challenge: tier === "low" ? "skip" : `${reviewers.map((entry) => entry.capability).join(", ") || "self-review"}; at most ${budget.cycles} cycle${budget.cycles === 1 ? "" : "s"}`,
      refine: tier === "low" ? "skip" : "resolve findings once; record assumptions and open questions",
      readerValidation: tier === "low" ? "skip" : tier === "medium" && !(READER_TYPES.has(docType.type) || publication === "external") ? "skip: internal peer audience" : `read as ${audience}`,
      publish: "save, update indexes and cross-references, summarize",
    },
    existing,
    preferUpdate: operation !== "create" || existing.some((doc) => doc.overlap >= 2),
    validation: {
      run: ["doc-intel check on every touched document", "the repository's own documentation build or link check, if it has one"],
      skip: "application test suites: no executable behavior changes",
      escalate: tier === "high" || tier === "critical" ? "verify each cited behavioral claim against code, a contract file or a targeted check; never against memory" : null,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Existing documentation inventory (bounded; names and first headings only)

const DOC_EXT = new Set([".md", ".mdx", ".rst", ".adoc", ".txt"]);
const SKIP_DIRS = new Set([".git", "node_modules", "vendor", "dist", "build", "out", "target", "bin", "obj", ".next", ".venv", "venv", "__pycache__", "coverage", ".claude"]);

function firstHeading(file) {
  try {
    if (statSync(file).size > 300_000) return "";
    const line = readFileSync(file, "utf8").split(/\r?\n/, 200).find((entry) => /^#{1,2}\s+\S/.test(entry) || /^title:\s*\S/.test(entry));
    return line ? line.replace(/^#+\s+|^title:\s*/, "").replace(/^["']|["']$/g, "").trim().slice(0, 120) : "";
  } catch {
    return "";
  }
}

export function findDocs(rootInput, { maxDepth = 5, maxDocs = 400 } = {}) {
  const root = resolve(rootInput);
  const docs = [];
  const queue = [{ path: root, depth: 0 }];
  while (queue.length && docs.length < maxDocs) {
    const { path, depth } = queue.shift();
    let entries = [];
    try {
      entries = readdirSync(path, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(path, entry.name);
      if (entry.isDirectory()) {
        if (depth < maxDepth && !SKIP_DIRS.has(entry.name) && !entry.name.startsWith(".")) queue.push({ path: full, depth: depth + 1 });
      } else if (DOC_EXT.has(extname(entry.name).toLowerCase()) && (depth === 0 || /(?:^|[\\/])(?:docs?|documentation|wiki|handbook|guides?|adr|decisions)(?:[\\/]|$)/i.test(relative(root, full)) || /^readme/i.test(entry.name))) {
        if (!/^(?:license|licence|notice|third[_-]?party)/i.test(entry.name)) docs.push({ path: relative(root, full).split(sep).join("/"), title: firstHeading(full) });
      }
      if (docs.length >= maxDocs) break;
    }
  }
  return docs.sort((a, b) => a.path.localeCompare(b.path));
}

// ---------------------------------------------------------------------------------------------
// Documentation impact of a code change

const IMPACT = [
  ["public-api", /(?:^|\/)(?:openapi|swagger)[\w.-]*\.(?:ya?ml|json)$|\.(?:proto|graphql|gql)$|(?:^|\/)(?:api|apis|routes?|controllers?|endpoints?|handlers?)\//i],
  ["database", /(?:^|\/)migrations?\/|\.sql$|(?:^|\/)schema\.[\w]+$|(?:^|\/)(?:entities|models)\//i],
  ["configuration", /(?:^|\/)(?:\.env\.(?:example|sample|template)|[\w.-]*\.example|appsettings[\w.-]*\.json|config\/[\w./-]+|[\w.-]+\.config\.[\w]+|settings\.[\w]+)$/i],
  ["deployment", /(?:^|\/)(?:Dockerfile[\w.-]*|docker-compose[\w.-]*\.ya?ml|compose\.ya?ml|Procfile|\.github\/workflows\/[\w.-]+|\.gitlab-ci\.yml|azure-pipelines[\w.-]*\.ya?ml|Jenkinsfile)$|(?:^|\/)(?:helm|charts|k8s|kubernetes|terraform|infra|deploy\w*)\//i],
  ["security", /(?:^|\/)(?:auth\w*|security|permissions?|policies|rbac|identity)\/|(?:auth|permission|policy|role)s?\.[\w]+$/i],
  ["user-facing", /(?:^|\/)(?:pages?|views?|screens?|components?|templates?|ui|frontend|app\/\(?[\w-]+\)?)\/|\.(?:vue|svelte|tsx|jsx|razor|cshtml|xaml|html)$/i],
  ["cli", /(?:^|\/)(?:bin|cmd|cli|commands?)\//i],
  ["dependencies", /(?:^|\/)(?:package\.json|pyproject\.toml|go\.mod|Cargo\.toml|composer\.json|pom\.xml|build\.gradle(?:\.kts)?|[\w.-]+\.csproj|Gemfile|pubspec\.yaml)$/i],
];
const NO_IMPACT = /\.(?:md|mdx|rst|adoc|txt)$|(?:^|\/)(?:docs?|documentation)\/|(?:^|\/)(?:tests?|__tests__|spec|e2e)\/|\.(?:test|spec)\.[a-z]+$|\.(?:css|scss|sass|less|styl|snap)$|(?:^|\/)[\w.-]*lock(?:\.json|\.yaml|\.yml)?$|(?:^|\/)\.(?:editorconfig|prettierrc[\w.]*|eslintrc[\w.]*|gitignore|gitattributes)$/i;

/**
 * Decide whether a change needs documentation work. Pure apart from reading the listed documents.
 * @param {string} rootInput
 * @param {{ files: string[], docs?: Array<{ path: string }> }} input
 */
export function assessImpact(rootInput, { files, docs }) {
  const root = resolve(rootInput);
  const changed = [...new Set(files.map((file) => file.replace(/\\/g, "/").replace(/^\.\//, "")).filter(Boolean))];
  const relevant = changed.filter((file) => !NO_IMPACT.test(file));
  const categories = {};
  for (const file of relevant) for (const [category, pattern] of IMPACT) if (pattern.test(file)) (categories[category] ??= []).push(file);

  // Documents that already name a changed file (by path or distinctive file name) are the first to check.
  const inventory = docs ?? findDocs(root);
  const touchedDocs = new Set(changed.filter((file) => DOC_EXT.has(extname(file).toLowerCase())));
  const names = relevant.map((file) => ({ file, base: file.split("/").pop() })).filter(({ base }) => base.length >= 6 && !/^(?:index|main|app|utils?|helpers?|types?)\./i.test(base));
  const candidates = [];
  for (const doc of inventory.slice(0, 400)) {
    if (touchedDocs.has(doc.path)) continue;
    let content = "";
    try {
      const full = join(root, doc.path);
      if (statSync(full).size > 300_000) continue;
      content = readFileSync(full, "utf8");
    } catch {
      continue;
    }
    const cites = names.filter(({ file, base }) => content.includes(file) || content.includes(base)).map(({ file }) => file);
    if (cites.length) candidates.push({ path: doc.path, cites: cites.slice(0, 5) });
    if (candidates.length >= 10) break;
  }

  const impactful = Object.keys(categories).filter((category) => category !== "dependencies" || Object.keys(categories).length === 1);
  const needed = impactful.length > 0 || candidates.length > 0;
  return {
    needed,
    changed: changed.length,
    categories,
    candidates,
    alreadyUpdated: [...touchedDocs],
    reason: needed
      ? `${impactful.length ? `affects ${impactful.join(", ")}` : "existing documents cite changed files"}${candidates.length ? `; ${candidates.length} document${candidates.length > 1 ? "s" : ""} cite${candidates.length > 1 ? "" : "s"} changed files` : ""}`
      : relevant.length
        ? "internal change: no public contract, configuration, deployment, security or user-facing surface, and no document cites the changed files"
        : "documentation, tests, styles or lockfiles only",
    next: needed ? "run doc-coauthoring in update mode, scoped to the categories and candidate documents above" : "skip documentation; record it as not applicable",
  };
}

// ---------------------------------------------------------------------------------------------
// Checking one document

const LINK = /!?\[[^\]\n]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
const SOURCE_REF = /`((?:\.{0,2}\/)?(?:[\w@.-]+\/)+[\w@.-]+\.[A-Za-z0-9]{1,8})(?:[:#]L?\d+(?:-L?\d+)?)?`/g;
const EMAIL = /(?<![A-Za-z0-9._%+:/-])[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;
const SAFE_EMAIL_DOMAIN = /(?:^|\.)(?:example\.(?:com|org|net)|test|invalid|localhost)$/i;

/** Where a site-absolute link may land: the repository root and any `docs/` at the root or one level down. */
function docRoots(root) {
  const roots = [root];
  for (const parent of [root, ...readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !SKIP_DIRS.has(entry.name) && !entry.name.startsWith(".")).map((entry) => join(root, entry.name))]) {
    if (existsSync(join(parent, "docs"))) roots.push(join(parent, "docs"));
  }
  return roots;
}

/** What the shared redactor would remove from one line (prefix/suffix difference), or null when nothing. */
function redactedValue(line) {
  const { text, count } = redactText(line);
  if (!count) return null;
  let start = 0;
  while (start < line.length && line[start] === text[start]) start += 1;
  let end = 0;
  while (end < line.length - start && line[line.length - 1 - end] === text[text.length - 1 - end]) end += 1;
  return line.slice(start, line.length - end);
}

const PLACEHOLDER = /^(?:<[^>]*>?|\$\{?[\w.]+\}?|\{\{?[\w.\s]+\}?\}?|%[\w]+%|\*+|x{3,}|\.{3}|your[\w-]*|example[\w-]*|changeme|placeholder|redacted|none|null|true|false|\[[\w-]*\]?)$/i;

/** A documentation line that merely names a credential is fine; a value that looks generated is not. */
function looksSecret(value) {
  const candidates = value.split(/[\s"'`,;]+/).map((part) => part.replace(/^[[(<]+|[\])>.]+$/g, "")).filter(Boolean);
  return candidates.some((part) => {
    if (PLACEHOLDER.test(part) || part.length < 8) return false;
    if (/-----BEGIN [A-Z ]*PRIVATE KEY/.test(value)) return true;
    const classes = [/[a-z]/, /[A-Z]/, /\d/].filter((pattern) => pattern.test(part)).length;
    return /\d/.test(part) && classes >= 2;
  });
}

/**
 * Check one document. Errors block publishing; warnings are reported for the author to judge.
 * @returns {{ file: string, errors: object[], warnings: object[] }}
 */
export function checkDoc(rootInput, fileInput) {
  const root = resolve(rootInput);
  const file = resolve(root, fileInput);
  const rel = relative(root, file).split(sep).join("/");
  const errors = [];
  const warnings = [];
  if (!existsSync(file)) return { file: rel, errors: [{ kind: "missing", detail: "document not found" }], warnings };
  const content = readFileSync(file, "utf8");
  const lines = content.split(/\r?\n/);
  const lineOf = (index) => content.slice(0, index).split(/\n/).length;

  // Code fences must balance, and a diagram fence must not be empty.
  let open = null;
  lines.forEach((line, index) => {
    const fence = line.match(/^\s*(```+|~~~+)\s*([\w-]*)/);
    if (!fence) return;
    if (!open) open = { marker: fence[1][0], language: fence[2].toLowerCase(), line: index + 1 };
    else if (fence[1][0] === open.marker) {
      if (["mermaid", "plantuml", "dot"].includes(open.language) && lines.slice(open.line, index).every((entry) => !entry.trim())) errors.push({ kind: "diagram", line: open.line, detail: `empty ${open.language} block` });
      else if (open.language === "mermaid" && !/^\s*(?:graph|flowchart|sequenceDiagram|classDiagram|stateDiagram|erDiagram|gantt|pie|journey|gitGraph|mindmap|timeline|quadrantChart|C4\w+|block|architecture|xychart|sankey|requirementDiagram|%%)/.test(lines.slice(open.line, index).find((entry) => entry.trim()) ?? "")) {
        errors.push({ kind: "diagram", line: open.line, detail: "mermaid block does not start with a diagram type" });
      }
      open = null;
    }
  });
  if (open) errors.push({ kind: "fence", line: open.line, detail: "unclosed code fence" });

  // Relative links must resolve. Remote links are not fetched: no network.
  const fenced = new Set();
  let inside = false;
  lines.forEach((line, index) => {
    if (/^\s*(```|~~~)/.test(line)) inside = !inside;
    else if (inside) fenced.add(index + 1);
  });
  for (const match of content.matchAll(LINK)) {
    const target = match[1];
    const line = lineOf(match.index);
    if (fenced.has(line) || /^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(target) || target.startsWith("{")) continue;
    const path = decodeURIComponent(target.split("#")[0].split("?")[0]);
    if (!path) continue;
    const bases = path.startsWith("/") ? docRoots(root) : [dirname(file)];
    const exists = (candidate) => [candidate, `${candidate}.md`, `${candidate}.mdx`, join(candidate, "index.md"), join(candidate, "README.md")].some((entry) => existsSync(entry));
    if (bases.some((base) => exists(join(base, path)))) continue;
    // A site-absolute link is resolved by the documentation site's router, not the file tree: the site build decides.
    if (path.startsWith("/")) warnings.push({ kind: "site-link", line, detail: `${target}: verify with the documentation build` });
    else errors.push({ kind: "broken-link", line, detail: target });
  }

  // Source references written as `path/to/file.ext` must exist: an unverifiable citation is not evidence.
  for (const match of content.matchAll(SOURCE_REF)) {
    const path = match[1].replace(/^\.\//, "");
    if (/^(?:https?|node_modules)\b/.test(path) || /[<>*{}]/.test(path)) continue;
    if (!existsSync(join(root, path)) && !existsSync(resolve(dirname(file), path))) warnings.push({ kind: "unverified-reference", line: lineOf(match.index), detail: path });
  }

  // Secrets are errors; real-looking personal email addresses are warnings (support addresses may be intended).
  const emails = [...content.matchAll(EMAIL)].filter((match) => !SAFE_EMAIL_DOMAIN.test(match[1]) && !match[0].startsWith("git@"));
  let secrets = 0;
  lines.forEach((line, index) => {
    const value = redactedValue(line.replace(EMAIL, ""));
    if (value === null || secrets >= 10) return;
    secrets += 1;
    if (looksSecret(value)) errors.push({ kind: "secret", line: index + 1, detail: "credential-shaped value; replace it with a placeholder or say where it is stored" });
    else warnings.push({ kind: "credential-label", line: index + 1, detail: "names a credential; confirm no real value is written here" });
  });
  for (const match of emails.slice(0, 10)) warnings.push({ kind: "personal-data", line: lineOf(match.index), detail: "email address: confirm it is a published contact, or use an example.com address" });

  // Leftover drafting markers must not be published.
  lines.forEach((line, index) => {
    if (!fenced.has(index + 1) && /\b(?:TODO|TBD|FIXME|XXX|lorem ipsum)\b/i.test(line)) warnings.push({ kind: "unfinished", line: index + 1, detail: line.trim().slice(0, 80) });
  });

  return { file: rel, errors, warnings };
}
