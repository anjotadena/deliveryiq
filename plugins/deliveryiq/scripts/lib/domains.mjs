// Business-domain discovery and task routing from repository evidence. Deterministic, bounded and
// industry-agnostic: no domain name (payroll, patients, orders...) is hardcoded anywhere. A domain is
// a word that the repository itself uses repeatedly in module/directory names, entity or file names,
// and documentation headings. The stop list below holds only structural vocabulary (layers, build
// folders, language packaging), never business terms.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";

import { classifyRisk, deriveGates, LIGHTWEIGHT_MAX_FILES, sensitiveDomain } from "../task-contract.mjs";

const SKIP = new Set(["node_modules", "dist", "build", "bin", "obj", "target", "vendor", "coverage", "venv", "__pycache__", "out", "packages-lock"]);
const TEST_DIR = /^(?:tests?|specs?|__tests__|__mocks__|fixtures?|e2e|mocks?|testdata|snapshots?)$/i;
const CODE = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".cs", ".java", ".kt", ".py", ".go", ".rs", ".php", ".rb", ".dart", ".swift", ".sql", ".vue", ".svelte", ".scala", ".proto", ".graphql", ".gql", ".prisma",
  ".ex", ".exs", ".erl", ".clj", ".fs", ".fsx", ".hs", ".ml", ".lua", ".pl", ".r", ".jl", ".c", ".cc", ".cpp", ".h", ".hpp", ".m", ".mm", ".vb", ".cbl", ".abap", ".groovy", ".cls", ".apex", ".tf", ".bicep"]);
// Contracts: schema, migrations, API and message definitions. A word that also names a contract is a
// stronger domain signal than a folder name alone.
const CONTRACT = /(?:^|\/)(?:migrations?|schemas?|entities|models|contracts?|openapi|proto|graphql|dto)\/|\.(?:sql|proto|graphql|gql|prisma)$/i;
const STOP = new Set(("src source app apps lib libs library common shared core util utils utility helper helpers base index main test tests spec specs docs doc config configs configuration " +
  "api apis web ui ux component components model models service services controller controllers domain domains infrastructure application features feature modules module package packages " +
  "public assets asset style styles types type interface interfaces dto dtos entity entities repository repositories handler handlers migration migrations script scripts tool tools " +
  "internal pkg cmd resources resource server client clients middleware routes route views view pages page layout layouts hooks store stores state reducers actions " +
  "contracts contract mapper mappers extensions extension abstractions abstraction impl implementation provider providers factory factories builder builders options settings " +
  "constants constant enums enum exceptions exception errors error validators validator validation schema schemas generated gen mock mocks stub stubs example examples sample samples " +
  "template templates default defaults data database db infra build tasks task jobs job queue event events command commands query queries request requests response responses " +
  "with from this that them then when where which will your what have into over under more most some such only also each other than their these those about after before").split(/\s+/));

const tokenize = (text) => text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
export const stem = (word) => (word.length > 4 && word.endsWith("ies") ? `${word.slice(0, -3)}y` : word.length > 4 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word);
export const meaningful = (text) => [...new Set(tokenize(text).filter((word) => word.length >= 4 && !STOP.has(word) && !/^\d+$/.test(word)).map(stem))];

function list(directory) {
  try {
    return readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }
}

function headings(file) {
  try {
    if (statSync(file).size > 200_000) return [];
    return readFileSync(file, "utf8").split(/\r?\n/).slice(0, 400).filter((line) => /^#{1,3}\s+\S/.test(line)).map((line) => line.replace(/^#+\s+/, "").trim());
  } catch {
    return [];
  }
}

/** Walk once (bounded): directory names, code file names, and markdown headings. */
function gather(root, { maxDepth = 4, maxEntries = 8_000 } = {}) {
  const dirs = [];
  const files = [];
  const docs = [];
  const tests = [];
  const queue = [{ path: root, depth: 0 }];
  let visited = 0;
  while (queue.length && visited < maxEntries) {
    const { path, depth } = queue.shift();
    for (const entry of list(path)) {
      visited += 1;
      const full = join(path, entry.name);
      const rel = relative(root, full).split(sep).join("/");
      if (entry.isDirectory()) {
        if (SKIP.has(entry.name) || entry.name.startsWith(".")) continue;
        // Test directories are walked for test evidence but never count as module structure.
        const inTests = TEST_DIR.test(entry.name) || TEST_DIR.test(rel.split("/")[0]) || rel.split("/").some((part) => TEST_DIR.test(part));
        if (!inTests) dirs.push(rel);
        if (depth < maxDepth) queue.push({ path: full, depth: depth + 1 });
      } else if (entry.isFile()) {
        const extension = extname(entry.name).toLowerCase();
        const testFile = /\.(?:test|spec)\./.test(entry.name) || rel.split("/").slice(0, -1).some((part) => TEST_DIR.test(part));
        if (CODE.has(extension) && testFile) tests.push(rel);
        else if (CODE.has(extension) && !/\.d\./.test(entry.name)) files.push(rel);
        else if ((extension === ".md" || extension === ".mdx") && (depth <= 1 || /^docs?\//i.test(rel))) docs.push(rel);
      }
    }
  }
  return { dirs, files, docs, tests, truncated: visited >= maxEntries };
}

/**
 * @param {string} rootInput
 * @param {{ experts?: Array<{ name: string, description: string, path: string, scope: string }>, ignore?: string[], recurrence?: Record<string, number>, provisionAfter?: number }} options
 */
export function discoverDomains(rootInput, { experts = [], ignore = [], recurrence = {}, provisionAfter = 3 } = {}) {
  const root = resolve(rootInput);
  const { dirs, files, docs, tests, truncated } = gather(root);
  const ignored = new Set(ignore.map((word) => stem(word.toLowerCase())));
  const skipped = new Set();
  const table = new Map();
  const touch = (word, kind, evidence) => {
    if (ignored.has(word)) {
      skipped.add(word);
      return;
    }
    const row = table.get(word) ?? { word, dirs: new Set(), files: new Set(), docs: new Set(), contracts: new Set(), tests: new Set(), vocabulary: new Map() };
    row[kind].add(evidence);
    table.set(word, row);
  };
  for (const file of tests) {
    const base = file.split("/").pop().replace(/\.[^.]+$/, "");
    for (const word of meaningful(base)) touch(word, "tests", file);
  }
  for (const dir of dirs) {
    const segments = dir.split("/");
    for (const word of meaningful(segments[segments.length - 1])) touch(word, "dirs", dir);
  }
  for (const file of files) {
    const base = file.split("/").pop().replace(/\.[^.]+$/, "");
    const words = meaningful(base);
    for (const word of words) {
      touch(word, CONTRACT.test(file) ? "contracts" : "files", file);
      // Vocabulary: the other words a domain's own file names use (entities, operations, states).
      const row = table.get(word);
      if (row) for (const other of words) if (other !== word) row.vocabulary.set(other, (row.vocabulary.get(other) ?? 0) + 1);
    }
    // Files inside a domain's own directory contribute their words too (an entity named without the domain word).
    for (const segment of file.split("/").slice(0, -1)) {
      for (const owner of meaningful(segment)) {
        const row = table.get(owner);
        if (row) for (const other of words) if (other !== owner) row.vocabulary.set(other, (row.vocabulary.get(other) ?? 0) + 1);
      }
    }
  }
  for (const doc of docs) for (const heading of headings(join(root, doc))) for (const word of meaningful(heading)) touch(word, "docs", `${doc}: ${heading.slice(0, 80)}`);

  const code = (row) => row.files.size + row.contracts.size;
  const candidates = [...table.values()]
    .map((row) => ({ ...row, score: row.dirs.size * 3 + row.files.size + row.contracts.size * 2 + row.tests.size + row.docs.size * 3 }))
    .filter((row) => (row.dirs.size >= 1 && row.dirs.size + code(row) >= 3) || (row.docs.size >= 1 && row.dirs.size + code(row) >= 2))
    .sort((a, b) => b.score - a.score || a.word.localeCompare(b.word))
    .slice(0, 15);

  // Vocabulary that only one candidate uses distinguishes it; shared or candidate words do not.
  const candidateWords = new Set(candidates.map((row) => row.word));
  const vocabularyOwners = new Map();
  for (const row of candidates) for (const term of row.vocabulary.keys()) vocabularyOwners.set(term, (vocabularyOwners.get(term) ?? 0) + 1);

  const expertTokens = experts.map((expert) => ({ expert, words: new Set(meaningful(`${expert.name} ${expert.description}`)) }));
  const domains = candidates.map((row) => {
    // Independent kinds of evidence: a folder name alone is never enough to call something a business domain.
    const kinds = [row.dirs.size && "structure", row.files.size && "code", row.contracts.size && "contracts", row.tests.size && "tests", row.docs.size && "documentation"].filter(Boolean);
    // Code, tests and folders name technical concepts as readily as business ones; only documentation that
    // describes the word, together with code that implements it, confirms a business domain.
    const confidence = row.docs.size && kinds.length >= 3 ? "confirmed" : kinds.length >= 2 ? "probable" : "weak";
    const covering = expertTokens.filter((entry) => entry.words.has(row.word)).map((entry) => entry.expert);
    const uses = recurrence[row.word] ?? 0;
    const recommendation = covering.length ? "reuse" : uses >= provisionAfter && confidence === "confirmed" ? "provision" : row.score >= 9 && confidence === "confirmed" ? "consult" : "observe";
    const vocabulary = [...row.vocabulary.entries()]
      .filter(([term]) => term.length >= 5 && !candidateWords.has(term) && vocabularyOwners.get(term) === 1)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 8)
      .map(([term]) => term);
    return {
      domain: row.word,
      score: row.score,
      confidence,
      evidenceKinds: kinds,
      vocabulary,
      evidence: { directories: [...row.dirs].slice(0, 4), files: [...row.files].slice(0, 4), contracts: [...row.contracts].slice(0, 3), tests: [...row.tests].slice(0, 3), documentation: [...row.docs].slice(0, 3) },
      coveredBy: covering.map((expert) => ({ name: expert.name, scope: expert.scope, path: expert.path })),
      recurrence: uses,
      recommendation,
      reason: covering.length ? `existing expert ${covering[0].name} already describes this domain` : recommendation === "provision" ? `needed in ${uses} tasks with no covering expert` : recommendation === "consult" ? "strong repository evidence, no expert; use a temporary consultation first" : `weak evidence (${kinds.join(", ") || "none"}); watch only`,
    };
  });
  return { root, scanned: { directories: dirs.length, files: files.length, tests: tests.length, documents: docs.length, truncated }, domains, skipped: [...skipped].sort() };
}

const DOC_ONLY = /\.(?:md|mdx|rst|txt|adoc)$|(?:^|\/)(?:docs?|documentation)\//i;
const STYLE_ONLY = /\.(?:css|scss|sass|less|styl)$/i;
const TEST_ONLY = /(?:^|\/)(?:tests?|__tests__|spec|e2e)\/|\.(?:test|spec)\.[a-z]+$/i;
const STYLE_WORDS = /\b(?:colou?r|spacing|padding|margin|font|typo|typography|wording|copy|css|styl(?:e|ing)|theme|icon|alignment|layout polish)\b/i;
const LOGIC_WORDS = /\b(?:calculat\w*|validat\w*|api|endpoint|query|database|permission|logic|rule|workflow|submit|save|auth\w*|payment|migrat\w*)\b/i;
const SECURITY = /\b(?:auth\w*|permission\w*|token|secret|encrypt\w*|tenant|inject\w*|password|oauth|session|credential\w*|rbac|sso)\b/i;
// Industry-neutral signals of business semantics versus purely technical work. Neither names a domain.
const BUSINESS = /\b(?:rules?|polic(?:y|ies)|calculat\w*|deduct\w*|eligib\w*|approv\w*|workflows?|post(?:s|ed|ing)?\s+(?:to|in|into)|reconcil\w*|valuat\w*|accru\w*|rates?|pric\w*|discounts?|fees?|charges?|refunds?|balances?|limits?|thresholds?|quotas?|entitle\w*|allocat\w*|prorat\w*|rounding|currenc\w*|cut-?offs?|status(?:es)? transitions?|state machine|business|compliance|regulat\w*|statutory|contributions?)\b/i;
const TECHNICAL = /\b(?:paginat\w*|refactor\w*|renam\w*|performance|perf|cach\w*|logging|lint\w*|format(?:ting)?|typos?|dependenc\w*|upgrade|bump|flaky|retr(?:y|ies)|timeouts?|memory|n\+1|dead code|clean ?up|type errors?|build|telemetry|metrics|tracing|off-by-one)\b/i;
const ARCH = /\b(?:architectur\w*|public api|breaking|shared (?:package|library)|new (?:service|module)|rewrite)\b/i;

/**
 * Pick the smallest set of capabilities a task needs. Pure: the same inputs always give the same plan.
 * @param {{ task: string, paths?: string[], domains?: ReturnType<typeof discoverDomains>["domains"], highRiskPaths?: string[] }} input
 */
export function routeTask({ task, paths = [], domains = [], highRiskPaths = [] }) {
  const files = paths.map((path) => path.replace(/\\/g, "/"));
  const docsOnly = files.length > 0 && files.every((file) => DOC_ONLY.test(file));
  const styleOnly = files.length > 0 ? files.every((file) => STYLE_ONLY.test(file)) : STYLE_WORDS.test(task) && !LOGIC_WORDS.test(task);
  const testOnly = files.length > 0 && files.every((file) => TEST_ONLY.test(file));
  const kind = docsOnly ? "docs-only" : styleOnly ? "style-only" : testOnly ? "tests-only" : "code";

  // Prose about a risky area, or restyling a page that shows it, is not itself risky: for these kinds only the
  // files touched count, never the words in the request.
  const presentationOnly = docsOnly || styleOnly;
  let risk = classifyRisk({ texts: presentationOnly ? [] : [task], files, highRiskPaths });
  const domainSensitive = !presentationOnly && sensitiveDomain({ texts: [task], files });
  // Words alone never make a task critical, but changing business rules (BUSINESS intent) inside a sensitive
  // domain is the case the critical profile exists for.
  if (domainSensitive && BUSINESS.test(task) && risk.tier !== "high") {
    risk = { ...risk, tier: "high", profile: "critical", reasons: ["changes business rules in a sensitive domain", ...risk.reasons].slice(0, 6) };
  }
  const gates = deriveGates(risk, { planApproval: "auto" });
  const words = new Set([...meaningful(task), ...files.flatMap((file) => meaningful(file))]);
  // Activation follows the business meaning of the task, not the directory it touches. A domain is
  // mentioned when the task or a path uses its name or its distinctive vocabulary; it is consulted only
  // when the task changes business behavior (or a high-risk area for non-technical reasons). A purely
  // technical or security-only change in a domain's code loads its knowledge as context, no expert.
  const mentioned = kind === "docs-only" || kind === "style-only" ? [] : domains.filter((entry) => words.has(entry.domain) || (entry.vocabulary ?? []).some((term) => words.has(term)));
  const business = BUSINESS.test(task);
  const technicalOnly = TECHNICAL.test(task) && !business;
  const securityOnly = SECURITY.test(task) && !business;
  const consultReason = business ? "changes business behavior" : (risk.tier === "high" || domainSensitive) && !technicalOnly && !securityOnly ? "high-risk change in this domain" : null;
  // Only confirmed domains get an expert; an unconfirmed one is context until documentation confirms it.
  const confirmed = (entry) => entry.confidence === undefined || entry.confidence === "confirmed";
  const relevant = consultReason ? mentioned.filter(confirmed) : [];
  const context = mentioned.filter((entry) => !relevant.includes(entry)).map((entry) => ({ domain: entry.domain, why: !confirmed(entry) ? `${entry.confidence} domain: not confirmed by documentation, so no expert` : technicalOnly ? "technical change: business semantics unchanged" : securityOnly ? "security change: security review, not business experts" : "business semantics unchanged; reuse accepted requirements" }));

  const capabilities = [];
  const skipped = [];
  const need = (capability, why) => capabilities.push({ capability, why });
  if (docsOnly) {
    need("documentation", "documentation files only");
    skipped.push("tests, review agents and domain consultation: nothing executable changes");
  } else if (styleOnly) {
    need("implementation", "presentation-only change");
    skipped.push("domain consultation: a styling change has no business rule to validate");
  } else {
    need("implementation", "code change");
    if (!testOnly) need("test-execution", "behavior change needs a regression guard at the lowest effective layer");
  }
  if (risk.tier !== "low" && !docsOnly) need("requirements-analysis", `risk ${risk.tier}: ${risk.reasons[0] ?? "wider change"}`);
  if (ARCH.test(task) || files.length > LIGHTWEIGHT_MAX_FILES) need("architecture-analysis", "architectural or multi-file impact");
  if (!presentationOnly && (SECURITY.test(task) || risk.reasons.some((reason) => SECURITY.test(reason)))) need("security-review", "security-sensitive area");
  if (risk.tier !== "low" && !docsOnly) need("code-review", gates.diffReview === "independent" ? "independent review required at this risk" : "independent review preferred at this risk");
  if (relevant.length) need("business-validation", `domain${relevant.length > 1 ? "s" : ""} ${relevant.map((entry) => entry.domain).join(", ")} touched`);

  const validation = docsOnly
    ? { scope: "none-executable", detail: "link and format checks only; do not run test suites" }
    : styleOnly
      ? { scope: "targeted", detail: "build and any visual or component tests for the touched files" }
      : risk.tier === "high"
        ? { scope: "full-gates-once", detail: "targeted checks while iterating; every required gate once on the final head" }
        : { scope: "targeted", detail: "tests covering the changed code; broad suite only if the final diff is wide" };

  return {
    kind,
    risk,
    path: docsOnly ? "lightweight" : gates.path,
    capabilities,
    domains: relevant.map((entry) => ({ domain: entry.domain, why: consultReason, recommendation: entry.recommendation, coveredBy: entry.coveredBy.map((expert) => expert.name) })),
    domainContext: context,
    crossDomain: relevant.length > 1,
    skipped,
    validation,
    collaboration: { initialConsultation: 1, resolutionRound: "only if consultants disagree on a material point", revalidation: "only if the plan changed materially", recursiveDelegation: false },
    parallelizable: capabilities.filter((entry) => ["business-validation", "security-review", "architecture-analysis"].includes(entry.capability)).map((entry) => entry.capability),
  };
}
