// Domain expert assessment, provisioning and lifecycle. The methodology is global; the experts and their
// knowledge belong to the repository. Nothing here names an industry: every domain, term and expert comes
// from discovery over the repository itself.
//
//   assessDomains   discovery + existing experts -> REUSE | ENHANCE | CONSOLIDATE | TEMPORARY | CREATE |
//                   DEPRECATE | SKIP | INVESTIGATE, each with a reason
//   expertDefinition  a concise, read-only project agent (native Claude Code format) for one domain
//   provisionExpert / retireExpert  idempotent writes, gated by the user's local grant and tracked in the
//                   scaffold manifest so a user's later edit makes the file user-owned and untouchable
//   consultationBrief  the bounded, evidence-scoped brief for one domain consultation

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { authorize, classifyTarget, effectiveAuthority } from "./ownership.mjs";

export const ACTIONS = ["REUSE", "ENHANCE", "CONSOLIDATE", "TEMPORARY", "CREATE", "DEPRECATE", "SKIP", "INVESTIGATE"];
export const VERDICTS = ["PASS", "PASS_WITH_ASSUMPTIONS", "BLOCKED", "NOT_APPLICABLE"];
export const EXPERT_KIND = "domain-expert";
const TEMPLATE_VERSION = 1;
const WRITE_TOOLS = ["edit", "write", "multiedit", "notebookedit", "bash", "powershell"];
const MANIFEST = ".claude/deliveryiq-scaffold.json";
const LEGACY_MANIFEST = ".claude/asterweave-scaffold.json";

const sha = (text) => createHash("sha256").update(text).digest("hex");
const base = (name) => String(name).toLowerCase().split("(")[0].trim();

/** True when the agent can change files or run commands (omitted tools inherit everything). */
export function canWrite(expert) {
  const denied = new Set((expert.disallowedTools ?? []).map(base));
  const tools = expert.tools === null || expert.tools === undefined ? WRITE_TOOLS : expert.tools.map(base);
  return tools.some((tool) => WRITE_TOOLS.includes(tool) && !denied.has(tool));
}

// ---------------------------------------------------------------------------------------------
// Manifest (shared with scaffold-repo: one record of what DeliveryIQ wrote)

function manifestPath(root) {
  return !existsSync(join(root, MANIFEST)) && existsSync(join(root, LEGACY_MANIFEST)) ? LEGACY_MANIFEST : MANIFEST;
}

export function readManifest(root) {
  const file = join(root, manifestPath(root));
  if (!existsSync(file)) return { schemaVersion: 1, pluginVersion: null, artifacts: [] };
  const value = JSON.parse(readFileSync(file, "utf8"));
  return { ...value, artifacts: Array.isArray(value.artifacts) ? value.artifacts : [] };
}

function writeManifest(root, manifest) {
  const file = join(root, manifestPath(root));
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ ...manifest, artifacts: [...manifest.artifacts].sort((a, b) => a.path.localeCompare(b.path)) }, null, 2)}\n`);
  renameSync(temporary, file);
}

const managedExperts = (root) => readManifest(root).artifacts.filter((artifact) => artifact.kind === EXPERT_KIND);

// ---------------------------------------------------------------------------------------------
// Assessment

/**
 * @param {{ domains: any[], skipped?: string[] }} discovery  from discoverDomains / domain-intel discover
 * @param {Array<{ name: string, description: string, path: string, scope: string, tools: string[]|null, disallowedTools?: string[], ownership?: string }>} experts  project and user agents
 * @param {{ managed?: Array<{ path: string, domain: string }>, provisionAfter?: number }} options
 */
export function assessDomains(discovery, experts, { managed = [], provisionAfter = 3 } = {}) {
  const coverage = new Map();
  for (const entry of discovery.domains) for (const covering of entry.coveredBy) coverage.set(covering.name, (coverage.get(covering.name) ?? 0) + 1);
  const byName = new Map(experts.map((expert) => [expert.name, expert]));

  const assessments = discovery.domains.map((entry) => {
    const covering = entry.coveredBy.map((covered) => byName.get(covered.name) ?? { ...covered, tools: [], description: "" });
    const decide = (action, reason, extra = {}) => ({ domain: entry.domain, action, reason, confidence: entry.confidence, evidenceKinds: entry.evidenceKinds, experts: covering.map((expert) => expert.name), recurrence: entry.recurrence, ...extra });
    if (covering.length > 1) return decide("CONSOLIDATE", `${covering.length} agents cover this domain (${covering.map((expert) => expert.name).join(", ")}); one owner avoids duplicate consultation`);
    if (covering.length === 1) {
      const [expert] = covering;
      const problems = [];
      if (canWrite(expert)) problems.push("can edit files or run commands; a business expert should be read-only (tools: Read, Grep, Glob, or disallowedTools)");
      if ((expert.description ?? "").split(/\s+/).filter(Boolean).length < 8) problems.push("description too short for Claude to know when to delegate to it");
      if ((coverage.get(expert.name) ?? 0) >= 3) problems.push(`also covers ${coverage.get(expert.name) - 1} other domains; consider narrowing`);
      return problems.length
        ? decide("ENHANCE", problems.join("; "), { owner: expert.ownership ?? "user-owned" })
        : decide("REUSE", `${expert.name} describes this domain and is read-only`);
    }
    if (entry.confidence !== "confirmed") return decide("INVESTIGATE", `evidence is ${entry.evidenceKinds.join(", ") || "a name only"}${entry.evidenceKinds.includes("documentation") ? "" : ", and no documentation describes it as a business capability"}; confirm before consulting anyone`);
    if (entry.recurrence >= provisionAfter) return decide("CREATE", `needed by ${entry.recurrence} tasks with no covering expert; a persistent read-only expert pays for itself`);
    return decide("TEMPORARY", `${entry.confidence} domain with no expert; a temporary read-only consultation when a task needs it (${entry.recurrence}/${provisionAfter} recurrences)`);
  });

  const discovered = new Set(discovery.domains.filter((entry) => entry.confidence !== "weak").map((entry) => entry.domain));
  for (const artifact of managed) {
    if (!discovered.has(artifact.domain)) assessments.push({ domain: artifact.domain, action: "DEPRECATE", reason: `managed expert ${artifact.path} serves a domain no longer evidenced in the repository`, experts: [artifact.path], managedPath: artifact.path });
  }
  for (const word of discovery.skipped ?? []) assessments.push({ domain: word, action: "SKIP", reason: "the repository marks this word as not a business domain (adapter domains.ignore)", experts: [] });
  const counts = Object.fromEntries(ACTIONS.map((action) => [action, assessments.filter((entry) => entry.action === action).length]).filter(([, count]) => count));
  return { assessments, counts };
}

// ---------------------------------------------------------------------------------------------
// Expert definition (native agent format: only `name`, `description` and `tools` are written)

/** Pick a name that collides with no existing agent; `null` when both candidates are taken by others. */
export function expertName(domain, existingNames, ownPath = null) {
  for (const name of [`${domain}-expert`, `${domain}-domain-expert`]) {
    const path = `.claude/agents/${name}.md`;
    if (!existingNames.has(name) || path === ownPath) return { name, path };
  }
  return null;
}

/**
 * @param {{ domain: string, vocabulary?: string[], evidence: Record<string, string[]> }} entry
 * @param {{ name: string, knowledge?: string[], related?: string[] }} options
 */
export function expertDefinition(entry, { name, knowledge = [], related = [] }) {
  const evidence = Object.values(entry.evidence ?? {}).flat().slice(0, 8);
  const terms = (entry.vocabulary ?? []).slice(0, 8);
  const sources = [...new Set([...knowledge, ...(entry.evidence?.documentation ?? []).map((item) => item.split(":")[0])])].slice(0, 6);
  const description = `Read-only ${entry.domain} domain expert for this repository. Use when a task changes ${entry.domain} business rules, workflows, calculations or acceptance criteria; not for styling, refactoring or purely technical changes.`;
  const lines = [
    "---",
    `name: ${name}`,
    `description: ${description}`,
    "tools: Read, Grep, Glob",
    "---",
    "",
    `<!-- deliveryiq: ${EXPERT_KIND} v${TEMPLATE_VERSION}; domain ${entry.domain}. Edit freely: once edited, DeliveryIQ treats this file as yours and never overwrites it. -->`,
    "",
    `You are the ${entry.domain} domain expert for this repository. You advise; you do not implement, run builds, tests or deployments, or change files.`,
    "",
    "## Scope",
    `- In scope: ${entry.domain} business rules, workflows, terminology, edge cases, acceptance criteria, and business validation of a change against approved requirements.`,
    `- Out of scope: code style, architecture, security review, and other domains${related.length ? ` (${related.join(", ")}: name the dependency and leave it to that domain's expert)` : ""}.`,
    "",
    "## Knowledge sources (read only what the task needs)",
    ...(sources.length ? sources.map((source) => `- ${source}`) : ["- No domain documentation exists yet. Recommend creating it; do not invent rules to fill the gap."]),
    ...evidence.map((path) => `- ${path}`),
    "",
    ...(terms.length ? ["## Terminology used in the code", `${terms.join(", ")}. Confirm meanings from the sources above; do not assume.`, ""] : []),
    "## How to work",
    "1. Restate the business objective and who is affected.",
    "2. Separate what the evidence verifies from what is documented, inferred, unknown, or proposed. Cite file paths.",
    "3. Challenge: missing rules, ambiguous terms, failure and exception paths, permissions, data to protect, other domains affected, what should be configurable, what is unnecessary now.",
    "4. Recommend a decision wherever evidence or a safe, reversible default allows; mark the rest as stakeholder decisions.",
    "5. Never invent legal or regulatory obligations. Distinguish law, customer policy, existing behavior, industry practice, and proposed default.",
    "6. Review existing test evidence rather than rerunning tests. Say which business scenarios must be protected; engineering chooses the test layer.",
    "",
    "## Decision authority and escalation",
    "You recommend; you never approve on a stakeholder's behalf, and a PASS is not certification. Escalate: unverified legal or regulatory requirements, conflicting stakeholder requirements, unresolved material financial, security or privacy risk, irreversible business operations, insufficient evidence for a high-risk decision.",
    "",
    "## Output (only what is relevant)",
    `Domain; task relevance; business objective; verdict (${VERDICTS.join(" | ")}); verified business rules (with evidence); material findings; recommended decisions; assumptions; acceptance criteria; failure scenarios; cross-domain dependencies; configuration recommendations; risks; stakeholder decisions required; evidence references.`,
    "",
  ];
  return lines.join("\n");
}

// ---------------------------------------------------------------------------------------------
// Provisioning and retirement

/**
 * Create or refresh the managed expert for one domain. Idempotent: the same definition writes nothing.
 * A managed file the user edited is theirs: it is reported, never overwritten.
 * @returns {{ status: "created"|"updated"|"unchanged"|"denied"|"user-owned"|"collision", path?: string, name?: string, reason: string, activation?: string }}
 */
export function provisionExpert(rootInput, entry, { adapter = null, existingAgents = [], knowledge = [], related = [] } = {}) {
  const root = resolve(rootInput);
  const current = managedExperts(root).find((artifact) => artifact.domain === entry.domain);
  const names = new Set(existingAgents.map((agent) => agent.name));
  const chosen = current ? { name: current.path.replace(/^\.claude\/agents\/|\.md$/g, ""), path: current.path } : expertName(entry.domain, names);
  if (!chosen) return { status: "collision", reason: `agents named ${entry.domain}-expert and ${entry.domain}-domain-expert already exist; reuse or rename one of them` };

  const content = expertDefinition(entry, { name: chosen.name, knowledge, related });
  const manifest = readManifest(root);
  const artifacts = new Map(manifest.artifacts.map((artifact) => [artifact.path, artifact]));
  const classification = classifyTarget(root, chosen.path, artifacts);
  if (classification.kind === "user-owned") return { status: "user-owned", path: chosen.path, name: chosen.name, reason: classification.drifted ? "you edited this managed expert, so it is yours now; DeliveryIQ will not overwrite it" : "a file you own already exists at this path" };
  if (classification.kind === "managed" && sha(readFileSync(join(root, chosen.path), "utf8")) === sha(content)) return { status: "unchanged", path: chosen.path, name: chosen.name, reason: "already up to date" };

  const action = classification.kind === "new" ? "create" : "modify";
  const decision = authorize({ target: chosen.path, action, authority: effectiveAuthority(root, adapter), classification });
  if (!decision.allowed) return { status: "denied", path: chosen.path, name: chosen.name, reason: decision.reason };

  const target = join(root, chosen.path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, { flag: action === "create" ? "wx" : "w" });
  artifacts.set(chosen.path, { path: chosen.path, kind: EXPERT_KIND, domain: entry.domain, sha256: sha(content), templateVersion: TEMPLATE_VERSION, evidence: Object.values(entry.evidence ?? {}).flat().slice(0, 6), stale: false });
  writeManifest(root, { ...manifest, artifacts: [...artifacts.values()] });
  return {
    status: action === "create" ? "created" : "updated",
    path: chosen.path,
    name: chosen.name,
    reason: decision.reason,
    // Claude Code watches .claude/agents and uses a changed definition on the next delegation, except for
    // directories added with --add-dir and sessions started with --disable-slash-commands.
    activation: "Claude Code picks up new or changed project agents within seconds; if this session was started with --disable-slash-commands or the repository is an --add-dir directory, restart, and use a temporary consultation until then.",
  };
}

/** Remove a managed expert the user has not edited. Needs the "remove" scope. Never removes user-owned agents. */
export function retireExpert(rootInput, domain, { adapter = null } = {}) {
  const root = resolve(rootInput);
  const manifest = readManifest(root);
  const artifact = manifest.artifacts.find((entry) => entry.kind === EXPERT_KIND && entry.domain === domain);
  if (!artifact) return { status: "not-managed", reason: `no DeliveryIQ-managed expert for ${domain}; user-owned agents are never removed` };
  const artifacts = new Map(manifest.artifacts.map((entry) => [entry.path, entry]));
  const classification = classifyTarget(root, artifact.path, artifacts);
  if (classification.kind === "new") {
    writeManifest(root, { ...manifest, artifacts: manifest.artifacts.filter((entry) => entry !== artifact) });
    return { status: "already-removed", path: artifact.path, reason: "the file was already gone; manifest entry dropped" };
  }
  if (classification.kind !== "managed") return { status: "user-owned", path: artifact.path, reason: "you edited this expert; it is yours now and will not be removed" };
  const decision = authorize({ target: artifact.path, action: "remove", authority: effectiveAuthority(root, adapter), classification });
  if (!decision.allowed) return { status: "denied", path: artifact.path, reason: decision.reason };
  unlinkSync(join(root, artifact.path));
  writeManifest(root, { ...manifest, artifacts: manifest.artifacts.filter((entry) => entry !== artifact) });
  return { status: "removed", path: artifact.path, reason: decision.reason };
}

export { managedExperts };
