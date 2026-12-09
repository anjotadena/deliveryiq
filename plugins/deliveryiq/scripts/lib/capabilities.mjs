// Capability resolution: the orchestrator asks for a capability ("implementation", "security-review")
// and this module finds the provider that will actually serve it, instead of assuming an agent name.
//
// Resolution order (first suitable, invocable provider wins):
//   1 configured   an explicit mapping in the repository adapter (`capabilities`, or `routing` for a stage)
//   2 project      an existing project agent or skill (also nested and user-level definitions)
//   3 plugin       a DeliveryIQ agent or skill
//   4 consult      a temporary specialist brief; nothing is written
//   5 provision    only when recurrence evidence says a persistent specialist pays for itself
//
// Matching is by what a provider says it does (name and description), never by file name alone, and
// a provider that cannot do the work (read-only tools for a writing capability, model-invocation
// disabled when the orchestrator must delegate) is reported as not invocable rather than chosen.

export const CAPABILITIES = {
  "requirements-analysis": { stage: "challenge", keywords: ["requirement", "acceptance", "user story", "challenge", "clarif", "scope", "ambigu", "assumption"], writes: false },
  "business-validation": { stage: null, keywords: ["business", "domain", "policy", "compliance", "regulat", "rule", "workflow", "validate"], writes: false },
  "architecture-analysis": { stage: "plan", keywords: ["architect", "design", "dependenc", "boundar", "adr", "trade-off", "decompos", "dag"], writes: false },
  implementation: { stage: "implement", keywords: ["implement", "build", "code", "feature", "fix", "develop", "refactor"], writes: true },
  "security-review": { stage: "review", keywords: ["security", "vulnerab", "threat", "authoriz", "authentic", "injection", "secret", "privacy"], writes: false },
  "test-execution": { stage: "test", keywords: ["test", "qa", "regression", "coverage", "fixture", "assert"], writes: true },
  "code-review": { stage: "review", keywords: ["review", "correctness", "maintainab", "quality", "staff", "diff"], writes: false },
  documentation: { stage: null, keywords: ["document", "readme", "docs", "changelog", "guide", "runbook"], writes: true },
  "pr-management": { stage: "submit-pr", keywords: ["pull request", "merge request", "pr ", "branch", "commit", "ci check"], writes: true },
  "deployment-validation": { stage: "verify", keywords: ["deploy", "smoke test", "post-deploy", "canary", "staging", "release readiness"], writes: false },
};

const WRITE_TOOLS = ["edit", "write", "bash", "powershell", "notebookedit"];
const SUITABLE_SCORE = 2;
const PROJECT_SCOPES = (scope) => scope === "project" || scope.startsWith("nested:");

function tokens(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9+#.\s-]/g, " ");
}

export function scoreProvider(item, capability) {
  const definition = CAPABILITIES[capability];
  if (!definition) throw new Error(`Unknown capability "${capability}". Known: ${Object.keys(CAPABILITIES).join(", ")}`);
  const name = tokens(item.name).replace(/-/g, " ");
  const description = tokens(item.description);
  let score = 0;
  let described = false;
  const matched = [];
  for (const keyword of definition.keywords) {
    const inDescription = description.includes(keyword);
    if (inDescription) described = true;
    if (name.includes(keyword)) {
      score += 3;
      matched.push(keyword);
    } else if (inDescription) {
      score += 1;
      matched.push(keyword);
    }
  }
  // A name alone never qualifies a provider: its own description must also describe the capability.
  return { score, matched, described };
}

// A bounded agent is the unit the orchestrator delegates to; a skill is a whole workflow, so agents come first.
const typeRank = (entry) => ({ agent: 0, skill: 1, command: 2 })[entry.type] ?? 3;

function canWrite(tools) {
  if (tools === null || tools === undefined) return true; // omitted tools means inherit everything
  return tools.some((tool) => WRITE_TOOLS.includes(tool.toLowerCase().split("(")[0]));
}

function invocation(item) {
  if (item.scope === "plugin:deliveryiq") return item.type === "agent" ? `deliveryiq:${item.name}` : `/deliveryiq:${item.name}`;
  return item.type === "agent" ? item.name : `/${item.name}`;
}

/** Why a provider cannot serve the capability right now, or null when it can. */
function blocker(item, capability, { delegate }) {
  if (!item.frontmatterValid) return `not invocable: ${item.error}`;
  if (CAPABILITIES[capability].writes && !canWrite(item.tools)) return `cannot perform ${capability}: its tools (${item.tools.join(", ")}) cannot write or run commands`;
  if ((item.type === "skill" || item.type === "command") && delegate && item.disableModelInvocation) return "skill is user-invoked only (disable-model-invocation); the orchestrator cannot call it";
  if (item.type === "command") return null;
  return null;
}

/** Providers sharing a bare agent name: the documented priority decides which one the bare name reaches. */
export function shadowedProviders(components) {
  const rank = { managed: 0, project: 2, user: 3 };
  const byName = new Map();
  for (const item of components.filter((entry) => entry.type === "agent" && !entry.scope.startsWith("plugin"))) {
    const list = byName.get(item.name) ?? [];
    list.push(item);
    byName.set(item.name, list);
  }
  const shadowed = [];
  for (const [name, list] of byName) {
    if (list.length < 2) continue;
    const ordered = [...list].sort((a, b) => (rank[PROJECT_SCOPES(a.scope) ? "project" : a.scope] ?? 5) - (rank[PROJECT_SCOPES(b.scope) ? "project" : b.scope] ?? 5));
    for (const loser of ordered.slice(1)) shadowed.push({ name, winner: ordered[0].path, shadowed: loser.path, scope: loser.scope });
  }
  return shadowed;
}

/**
 * @param {ReturnType<import("./config-inventory.mjs").inventoryConfig>} inventory
 * @param {string} capability
 * @param {{ adapter?: any, recurrence?: number, provisionAfter?: number, delegate?: boolean, types?: string[] }} options
 *   `types` narrows the provider kinds considered (a reviewer must be a bounded agent, not a whole workflow skill).
 *   An adapter-configured agent is always honored.
 */
export function resolveCapability(inventory, capability, { adapter = null, recurrence = 0, provisionAfter = 3, delegate = true, types = ["agent", "skill", "command"] } = {}) {
  const definition = CAPABILITIES[capability];
  if (!definition) throw new Error(`Unknown capability "${capability}". Known: ${Object.keys(CAPABILITIES).join(", ")}`);
  const shadows = shadowedProviders(inventory.components);
  const shadowedPaths = new Set(shadows.map((entry) => entry.shadowed));
  const warnings = [];

  const candidates = inventory.components
    .filter((item) => types.includes(item.type))
    .map((item) => ({ item, ...scoreProvider(item, capability) }))
    .filter((entry) => entry.score >= SUITABLE_SCORE && entry.described)
    .map((entry) => {
      const reason = blocker(entry.item, capability, { delegate }) ?? (shadowedPaths.has(entry.item.path) ? `shadowed by a higher-priority agent with the same name; reach it only if the winner is removed` : null);
      return {
        type: entry.item.type,
        name: entry.item.name,
        scope: entry.item.scope,
        path: entry.item.path,
        invokeAs: invocation(entry.item),
        score: entry.score,
        matched: entry.matched,
        invocable: reason === null,
        reason,
        broadTools: entry.item.tools === null && !CAPABILITIES[capability].writes,
      };
    })
    .sort((a, b) => Number(b.invocable) - Number(a.invocable) || typeRank(a) - typeRank(b) || b.score - a.score || a.name.localeCompare(b.name));

  const usable = candidates.filter((entry) => entry.invocable);
  const configured = configuredName(adapter, capability, definition.stage);
  if (configured) {
    const hit = candidates.find((entry) => entry.name === configured.agent && entry.invocable) ?? inventory.components.find((item) => item.name === configured.agent && PROJECT_SCOPES(item.scope) && item.frontmatterValid);
    if (hit) return { capability, resolution: "configured", chosen: summarize(hit, configured), alternatives: usable.filter((entry) => entry.name !== configured.agent).slice(0, 3), warnings };
    warnings.push(`configured provider "${configured.agent}" for ${capability} was not found as a valid project agent; falling back to discovery`);
  }

  const project = usable.find((entry) => PROJECT_SCOPES(entry.scope) || entry.scope === "user");
  if (project) return { capability, resolution: PROJECT_SCOPES(project.scope) ? "project" : "user", chosen: project, alternatives: usable.filter((entry) => entry !== project).slice(0, 3), warnings };
  const plugin = usable.find((entry) => entry.scope === "plugin:deliveryiq");
  if (plugin) return { capability, resolution: "plugin", chosen: plugin, alternatives: usable.filter((entry) => entry !== plugin).slice(0, 3), warnings };

  const blocked = candidates.filter((entry) => !entry.invocable).slice(0, 3);
  if (recurrence >= provisionAfter) {
    return { capability, resolution: "provision", chosen: null, alternatives: blocked, warnings: [...warnings, `${recurrence} tasks needed ${capability} with no provider; a persistent specialist is justified (requires authorization to create)`] };
  }
  return { capability, resolution: "consult", chosen: null, alternatives: blocked, warnings: [...warnings, `no invocable provider; use a temporary read-only consultation (recurrence ${recurrence}/${provisionAfter})`] };
}

function configuredName(adapter, capability, stage) {
  const direct = adapter?.capabilities?.[capability];
  if (direct?.agent) return { agent: direct.agent, skills: direct.skills ?? [], via: `capabilities.${capability}` };
  const routed = stage ? adapter?.routing?.[stage] : null;
  if (routed?.agent) return { agent: routed.agent, skills: routed.skills ?? [], via: `routing.${stage}` };
  return null;
}

function summarize(hit, configured) {
  if (hit.invokeAs) return { ...hit, via: configured.via, skills: configured.skills };
  return { type: hit.type, name: hit.name, scope: hit.scope, path: hit.path, invokeAs: invocation(hit), invocable: true, via: configured.via, skills: configured.skills };
}
