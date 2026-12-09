// Business-domain discovery and task routing from repository evidence. Deterministic, bounded and
// industry-agnostic: no domain name (payroll, patients, orders...) is hardcoded anywhere. A domain is
// a word that the repository itself uses repeatedly in module/directory names, entity or file names,
// and documentation headings. The stop list below holds only structural vocabulary (layers, build
// folders, language packaging), never business terms.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";

import { classifyRisk, deriveGates, LIGHTWEIGHT_MAX_FILES } from "../task-contract.mjs";

const SKIP = new Set(["node_modules", "dist", "build", "bin", "obj", "target", "vendor", "coverage", "venv", "__pycache__", "out", "packages-lock"]);
const TEST_DIR = /^(?:tests?|specs?|__tests__|__mocks__|fixtures?|e2e|mocks?|testdata|snapshots?)$/i;
const CODE = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".cs", ".java", ".kt", ".py", ".go", ".rs", ".php", ".rb", ".dart", ".swift", ".sql", ".vue", ".svelte", ".scala"]);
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
  const queue = [{ path: root, depth: 0 }];
  let visited = 0;
  while (queue.length && visited < maxEntries) {
    const { path, depth } = queue.shift();
    for (const entry of list(path)) {
      visited += 1;
      const full = join(path, entry.name);
      const rel = relative(root, full).split(sep).join("/");
      if (entry.isDirectory()) {
        if (SKIP.has(entry.name) || entry.name.startsWith(".") || TEST_DIR.test(entry.name)) continue;
        dirs.push(rel);
        if (depth < maxDepth) queue.push({ path: full, depth: depth + 1 });
      } else if (entry.isFile()) {
        const extension = extname(entry.name).toLowerCase();
        if (CODE.has(extension) && !/\.(?:test|spec|d)\./.test(entry.name)) files.push(rel);
        else if ((extension === ".md" || extension === ".mdx") && (depth <= 1 || /^docs?\//i.test(rel))) docs.push(rel);
      }
    }
  }
  return { dirs, files, docs, truncated: visited >= maxEntries };
}

/**
 * @param {string} rootInput
 * @param {{ experts?: Array<{ name: string, description: string, path: string, scope: string }>, ignore?: string[], recurrence?: Record<string, number>, provisionAfter?: number }} options
 */
export function discoverDomains(rootInput, { experts = [], ignore = [], recurrence = {}, provisionAfter = 3 } = {}) {
  const root = resolve(rootInput);
  const { dirs, files, docs, truncated } = gather(root);
  const ignored = new Set(ignore.map((word) => stem(word.toLowerCase())));
  const table = new Map();
  const touch = (word, kind, evidence) => {
    if (ignored.has(word)) return;
    const row = table.get(word) ?? { word, dirs: new Set(), files: new Set(), docs: new Set() };
    row[kind].add(evidence);
    table.set(word, row);
  };
  for (const dir of dirs) {
    const segments = dir.split("/");
    for (const word of meaningful(segments[segments.length - 1])) touch(word, "dirs", dir);
  }
  for (const file of files) {
    const base = file.split("/").pop().replace(/\.[^.]+$/, "");
    for (const word of meaningful(base)) touch(word, "files", file);
  }
  for (const doc of docs) for (const heading of headings(join(root, doc))) for (const word of meaningful(heading)) touch(word, "docs", `${doc}: ${heading.slice(0, 80)}`);

  const candidates = [...table.values()]
    .map((row) => ({ ...row, score: row.dirs.size * 3 + row.files.size + row.docs.size * 3 }))
    .filter((row) => (row.dirs.size >= 1 && row.dirs.size + row.files.size >= 3) || (row.docs.size >= 1 && row.dirs.size + row.files.size >= 2))
    .sort((a, b) => b.score - a.score || a.word.localeCompare(b.word))
    .slice(0, 15);

  const expertTokens = experts.map((expert) => ({ expert, words: new Set(meaningful(`${expert.name} ${expert.description}`)) }));
  const domains = candidates.map((row) => {
    const covering = expertTokens.filter((entry) => entry.words.has(row.word)).map((entry) => entry.expert);
    const uses = recurrence[row.word] ?? 0;
    const recommendation = covering.length ? "reuse" : uses >= provisionAfter ? "provision" : row.score >= 9 ? "consult" : "observe";
    return {
      domain: row.word,
      score: row.score,
      evidence: { directories: [...row.dirs].slice(0, 4), files: [...row.files].slice(0, 4), documentation: [...row.docs].slice(0, 3) },
      coveredBy: covering.map((expert) => ({ name: expert.name, scope: expert.scope, path: expert.path })),
      recurrence: uses,
      recommendation,
      reason: covering.length ? `existing expert ${covering[0].name} already describes this domain` : recommendation === "provision" ? `needed in ${uses} tasks with no covering expert` : recommendation === "consult" ? "strong repository evidence, no expert; use a temporary consultation first" : "weak evidence; watch only",
    };
  });
  return { root, scanned: { directories: dirs.length, files: files.length, documents: docs.length, truncated }, domains };
}

const DOC_ONLY = /\.(?:md|mdx|rst|txt|adoc)$|(?:^|\/)(?:docs?|documentation)\//i;
const STYLE_ONLY = /\.(?:css|scss|sass|less|styl)$/i;
const TEST_ONLY = /(?:^|\/)(?:tests?|__tests__|spec|e2e)\/|\.(?:test|spec)\.[a-z]+$/i;
const STYLE_WORDS = /\b(?:colou?r|spacing|padding|margin|font|typo|typography|wording|copy|css|styl(?:e|ing)|theme|icon|alignment|layout polish)\b/i;
const LOGIC_WORDS = /\b(?:calculat\w*|validat\w*|api|endpoint|query|database|permission|logic|rule|workflow|submit|save|auth\w*|payment|migrat\w*)\b/i;
const SECURITY = /\b(?:auth\w*|permission\w*|token|secret|encrypt\w*|tenant|inject\w*|password|oauth|session|credential\w*|rbac|sso)\b/i;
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
  const risk = classifyRisk({ texts: presentationOnly ? [] : [task], files, highRiskPaths });
  const gates = deriveGates(risk, { planApproval: "auto" });
  const words = new Set([...meaningful(task), ...files.flatMap((file) => meaningful(file))]);
  const relevant = kind === "docs-only" || kind === "style-only" ? [] : domains.filter((entry) => words.has(entry.domain));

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
    domains: relevant.map((entry) => ({ domain: entry.domain, recommendation: entry.recommendation, coveredBy: entry.coveredBy.map((expert) => expert.name) })),
    skipped,
    validation,
    collaboration: { initialConsultation: 1, resolutionRound: "only if consultants disagree on a material point", revalidation: "only if the plan changed materially", recursiveDelegation: false },
    parallelizable: capabilities.filter((entry) => ["business-validation", "security-review", "architecture-analysis"].includes(entry.capability)).map((entry) => entry.capability),
  };
}
