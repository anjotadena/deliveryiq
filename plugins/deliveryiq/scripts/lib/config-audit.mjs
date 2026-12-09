// Deterministic audit of a repository's Claude Code configuration: classifies every component and
// reports real runtime conflicts. It does not use a model and never edits anything.
//
// "Real conflict" means something the documented runtime semantics make happen (a shadowed agent, a
// hook that runs twice, a deny that silently kills an allow). Merely similar content is reported as
// an `overlap` with low confidence, never as a duplicate.

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { CAPABILITIES, resolveCapability, shadowedProviders } from "./capabilities.mjs";
import { PLUGIN_ROOT, extractHooks, scrub } from "./config-inventory.mjs";

const READ_ONLY_ROLE = /\b(?:review\w*|audit\w*|advis\w*|consult\w*|expert|specialist|analy\w+|assess\w*|validat\w*)\b/i;
const WRITING_ROLE = /\b(?:implement\w*|build\w*|fix\w*|develop\w*|write\w*|generat\w*)\b/i;
const ORCHESTRATOR = /\b(?:orchestrat\w*|end[- ]to[- ]end|full[- ]delivery|delivery (?:pipeline|workflow|loop)|autonomous\w* deliver\w*|issue[- ]to[- ]pr)\b/i;
const STAGE_WORDS = ["implement", "test", "review", "pull request", "plan", "verify"];
const FULL_SUITE = /\b(?:always|must|every|each|before (?:each |every |any )?(?:commit|push|pr|pull request|merge))\b.{0,80}\b(?:full|entire|whole|all)\b.{0,30}\b(?:tests?|test suite|suite)\b/i;
const NO_FULL_SUITE = /\b(?:never|do not|don't|avoid)\b.{0,50}\b(?:full|entire|whole|all)\b.{0,30}\b(?:tests?|test suite|suite)\b/i;
const LAUNCH_BYTES_WARN = 30_000;
const FILE_LINES_WARN = 200;

function words(text) {
  return new Set(String(text).toLowerCase().match(/[a-z]{4,}/g) ?? []);
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared / (a.size + b.size - shared);
}

function readLines(file) {
  try {
    return readFileSync(file, "utf8").split(/\r?\n/);
  } catch {
    return [];
  }
}

function pluginHooks() {
  try {
    return extractHooks(JSON.parse(readFileSync(join(PLUGIN_ROOT, "hooks", "hooks.json"), "utf8")).hooks);
  } catch {
    return [];
  }
}

const scriptName = (command) => (command.replace(/\$\{[^}]+\}/g, "").match(/([\w.-]+\.(?:mjs|js|cjs|py|sh|ps1))/) ?? [])[1] ?? null;

export function auditConfig(inventory, { adapter = null } = {}) {
  const conflicts = [];
  const add = (conflict) => conflicts.push({ confidence: "high", requiresAuthorization: false, ...conflict });
  const own = inventory.components.filter((item) => item.scope !== "plugin:deliveryiq");
  const classes = new Map(own.map((item) => [item.path + "|" + item.scope, { path: item.path, type: item.type, scope: item.scope, name: item.name, ownership: item.ownership, classification: "KEEP", reason: "valid, uniquely named, and no conflict found" }]));
  const mark = (item, classification, reason, extra = {}) => {
    const entry = classes.get(item.path + "|" + item.scope);
    if (!entry) return;
    const priority = ["KEEP", "REUSE", "ENHANCE", "REFACTOR", "CONSOLIDATE", "DEPRECATE", "REMOVE", "BLOCKED"];
    if (priority.indexOf(classification) >= priority.indexOf(entry.classification)) Object.assign(entry, { classification, reason }, extra);
  };

  // Invalid definitions cannot be invoked by anything.
  for (const item of own) if (!item.frontmatterValid) mark(item, "BLOCKED", item.error, { requiresAuthorization: false });

  // Same bare agent name in several scopes: the documented priority decides who wins.
  for (const entry of shadowedProviders(inventory.components)) {
    const loser = own.find((item) => item.path === entry.shadowed && item.scope === entry.scope);
    add({ kind: "shadowed-provider", severity: "medium", items: [entry.winner, entry.shadowed], detail: `agent "${entry.name}" is defined twice; the bare name reaches ${entry.winner}, not ${entry.shadowed}`, resolution: "keep the winner; rename or remove the shadowed definition if it is not meant to be reachable", requiresAuthorization: true });
    if (loser) mark(loser, "DEPRECATE", `shadowed by ${entry.winner} (higher priority, same name)`, { requiresAuthorization: true });
  }

  // A legacy command with the same name as a skill never runs: the skill takes precedence.
  for (const command of own.filter((item) => item.type === "command")) {
    const skill = own.find((item) => item.type === "skill" && item.name === command.name);
    if (skill) {
      add({ kind: "command-skill-collision", severity: "low", items: [command.path, skill.path], detail: `/${command.name} exists as a command and a skill; the skill takes precedence`, resolution: "remove the command after confirming the skill covers it", requiresAuthorization: true });
      mark(command, "DEPRECATE", `superseded by skill ${skill.path} (same name, skill wins)`, { requiresAuthorization: true });
    }
  }

  // Identical bodies under different names are demonstrable duplicates; similar descriptions are only an overlap.
  const byType = new Map();
  for (const item of own.filter((entry) => entry.frontmatterValid && ["agent", "skill", "command"].includes(entry.type))) byType.set(item.type, [...(byType.get(item.type) ?? []), item]);
  for (const list of byType.values()) {
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const [a, b] = [list[i], list[j]];
        if (a.name === b.name) continue;
        if (a.bodySha256 === b.bodySha256 && a.bodySha256) {
          add({ kind: "duplicate", severity: "medium", items: [a.path, b.path], detail: `identical instructions under different names (${a.name}, ${b.name})`, resolution: "consolidate into one and point the other's callers at it", requiresAuthorization: true });
          mark(a, "CONSOLIDATE", `identical body to ${b.path}`, { requiresAuthorization: true });
          mark(b, "CONSOLIDATE", `identical body to ${a.path}`, { requiresAuthorization: true });
        } else if (jaccard(words(`${a.name} ${a.description}`), words(`${b.name} ${b.description}`)) >= 0.6) {
          add({ kind: "overlap", severity: "low", confidence: "low", items: [a.path, b.path], detail: `descriptions of ${a.name} and ${b.name} are largely the same; they may be redundant or deliberately distinct`, resolution: "review whether one can serve both; DeliveryIQ will not choose between them by name", requiresAuthorization: false });
          mark(a, "CONSOLIDATE", `description overlaps ${b.name} (low confidence)`);
          mark(b, "CONSOLIDATE", `description overlaps ${a.name} (low confidence)`);
        }
      }
    }
  }

  // Another delivery orchestrator: two coordinators for one delivery would duplicate analysis, tests and reviews.
  const orchestrators = own.filter((item) => ["agent", "skill", "command"].includes(item.type) && item.frontmatterValid && (ORCHESTRATOR.test(item.description) || ORCHESTRATOR.test(item.name)) && (item.tools === null || item.tools?.some((tool) => /^(agent|task)\b/i.test(tool)) || STAGE_WORDS.filter((word) => item.bodyPreview.toLowerCase().includes(word)).length >= 2));
  if (orchestrators.length) {
    const owner = adapter?.integration?.orchestrator ?? "deliveryiq";
    add({ kind: "multiple-orchestrators", severity: "high", items: orchestrators.map((item) => item.path), detail: `${orchestrators.length} project component(s) describe a full delivery workflow in addition to DeliveryIQ's`, resolution: owner === "deliveryiq" ? "DeliveryIQ stays the single coordinator; project orchestrators are used only as stage providers, never run as a second full workflow. Set integration.orchestrator to \"project:<agent>\" in the adapter to delegate stages to it instead." : `ownership is set to ${owner}: DeliveryIQ delegates implement..review as one bounded assignment and keeps the task contract, verification gate and PR.`, requiresAuthorization: false });
    for (const item of orchestrators) mark(item, "REUSE", "project orchestrator: used as a stage provider; DeliveryIQ does not run it as a second full workflow");
  }

  // Hooks: identical handlers in settings files are de-duplicated by Claude Code; plugin copies are not.
  const ours = pluginHooks();
  const ourScripts = new Set(ours.map((hook) => scriptName(hook.command)).filter(Boolean));
  const seen = new Map();
  for (const settings of inventory.settings) {
    for (const hook of settings.hooks) {
      const key = `${hook.event}|${hook.matcher}|${hook.command}`;
      if (seen.has(key)) add({ kind: "duplicate-hook-settings", severity: "info", items: [seen.get(key), settings.path], detail: `identical ${hook.event} hook in two settings files; Claude Code runs it once`, resolution: "no action needed", confidence: "high" });
      else seen.set(key, settings.path);
      const script = scriptName(hook.command);
      if (script && ourScripts.has(script)) add({ kind: "duplicate-hook-plugin", severity: "high", items: [settings.path], detail: `${settings.path} runs ${script}, which the DeliveryIQ plugin also runs; plugin hooks are not de-duplicated against settings, so it executes twice`, resolution: "remove the settings hook, or disable the plugin's", requiresAuthorization: true });
    }
  }

  // Permissions: deny wins at every level; bypass modes and blanket allows weaken the whole policy.
  const denies = new Map();
  for (const settings of inventory.settings) for (const rule of settings.permissions.deny) denies.set(rule, settings.path);
  for (const settings of inventory.settings) {
    for (const rule of settings.permissions.allow) {
      if (denies.has(rule)) add({ kind: "dead-allow", severity: "low", items: [settings.path, denies.get(rule)], detail: `allow rule ${rule} is overridden by a deny in ${denies.get(rule)} (deny wins at every level)`, resolution: "remove the dead allow rule", requiresAuthorization: true });
      if (/^(?:\*|Bash|PowerShell|Bash\(\*\)|PowerShell\(\*\))$/.test(rule)) add({ kind: "broad-allow", severity: "medium", items: [settings.path], detail: `${settings.path} allows every ${rule === "*" ? "tool" : "command"} (${rule})`, resolution: "narrow it to the commands the repository actually needs", requiresAuthorization: true });
    }
    if (settings.defaultMode === "bypassPermissions") add({ kind: "permission-bypass", severity: "high", items: [settings.path], detail: `${settings.path} sets defaultMode bypassPermissions`, resolution: "DeliveryIQ never relies on or enables bypass modes; remove it unless the sandbox is intentional", requiresAuthorization: true });
  }

  // Testing policy: the same "run everything" mandate in several places multiplies validation cost.
  const policyFiles = [...inventory.memory.map((item) => ({ path: item.path, file: item.absolute })), ...inventory.components.filter((item) => item.type === "rule" && item.scope !== "plugin:deliveryiq").map((item) => ({ path: item.path, file: item.absolute }))];
  const mandates = [];
  const forbids = [];
  for (const { path, file } of policyFiles) {
    readLines(file).forEach((line, index) => {
      if (FULL_SUITE.test(line)) mandates.push({ path, line: index + 1, text: scrub(line.trim()).slice(0, 160) });
      if (NO_FULL_SUITE.test(line)) forbids.push({ path, line: index + 1, text: scrub(line.trim()).slice(0, 160) });
    });
  }
  const mandateFiles = [...new Set(mandates.map((entry) => entry.path))];
  if (mandateFiles.length >= 2) add({ kind: "repeated-validation", severity: "medium", confidence: "medium", items: mandateFiles, detail: `${mandateFiles.length} files each mandate running the full test suite; every agent or hook that obeys them reruns it`, resolution: "state the policy once (CLAUDE.md or one rule) and let DeliveryIQ's coordinated validation plan own execution", requiresAuthorization: true, evidence: mandates.slice(0, 4) });
  if (mandates.length && forbids.length && mandates[0].path !== forbids[0].path) add({ kind: "contradictory-testing-policy", severity: "high", confidence: "medium", items: [mandates[0].path, forbids[0].path], detail: "one file mandates running the full suite while another forbids it", resolution: "decide the policy with the repository owner; DeliveryIQ will follow neither silently and falls back to risk-based targeted validation", requiresAuthorization: true, evidence: [mandates[0], forbids[0]] });

  // Context cost: launch-loaded memory and unscoped rules are paid for on every session.
  const launch = [...inventory.memory.filter((item) => item.loaded === "launch"), ...inventory.components.filter((item) => item.type === "rule" && item.status === "loaded")];
  const launchBytes = launch.reduce((sum, item) => sum + item.bytes, 0);
  for (const item of launch) {
    if (item.lines > FILE_LINES_WARN) {
      add({ kind: "context-bloat", severity: "low", items: [item.path], detail: `${item.path} is loaded every session and has ${item.lines} lines`, resolution: "move module-specific guidance into path-scoped rules (paths: frontmatter) so it loads only when relevant", requiresAuthorization: true });
      const owned = own.find((entry) => entry.path === item.path);
      if (owned) mark(owned, "REFACTOR", `${item.lines} lines loaded at launch; split into path-scoped rules`, { requiresAuthorization: true });
    }
  }
  if (launchBytes > LAUNCH_BYTES_WARN) add({ kind: "context-bloat", severity: "medium", items: launch.map((item) => item.path), detail: `${launchBytes} bytes (about ${Math.round(launchBytes / 4)} tokens) of instructions load at the start of every session`, resolution: "trim or path-scope the largest files", requiresAuthorization: true });

  // Least privilege for read-only roles, and for agents that never declared their tools.
  for (const item of own.filter((entry) => entry.type === "agent" && entry.frontmatterValid)) {
    const roleText = `${item.name} ${item.description}`;
    const reads = READ_ONLY_ROLE.test(roleText) && !WRITING_ROLE.test(item.name);
    if (reads && item.tools === null) {
      add({ kind: "over-broad-tools", severity: "medium", items: [item.path], detail: `${item.name} reads like a read-only role but declares no tools, so it inherits every tool`, resolution: "add tools: Read, Grep, Glob (and Bash only if it must run checks)", requiresAuthorization: true });
      mark(item, "ENHANCE", "read-only role with inherited tools; restrict to read tools", { requiresAuthorization: true });
    } else if (reads && item.tools?.some((tool) => /^(edit|write|notebookedit)$/i.test(tool))) {
      add({ kind: "over-broad-tools", severity: "medium", items: [item.path], detail: `${item.name} reads like a review/advisory role but can edit files`, resolution: "remove Edit/Write unless it is meant to change code", requiresAuthorization: true });
      mark(item, "ENHANCE", "advisory role can edit files; remove write tools", { requiresAuthorization: true });
    }
  }

  // Drift between what DeliveryIQ generated and what is on disk.
  for (const item of own.filter((entry) => entry.ownership === "managed-drifted")) {
    add({ kind: "managed-drift", severity: "medium", items: [item.path], detail: `${item.path} was generated by DeliveryIQ but has been edited since`, resolution: "treated as user-owned from now on; sync will not overwrite it", requiresAuthorization: false });
    mark(item, "KEEP", "was DeliveryIQ-managed, now locally edited: treated as user-owned and never overwritten");
  }

  // Which project components genuinely serve a capability.
  const serves = [];
  for (const capability of Object.keys(CAPABILITIES)) {
    const result = resolveCapability(inventory, capability, { adapter });
    if (result.chosen && (result.resolution === "project" || result.resolution === "user" || result.resolution === "configured")) {
      serves.push({ capability, provider: result.chosen.name, resolution: result.resolution });
      const item = own.find((entry) => entry.name === result.chosen.name && entry.path === result.chosen.path);
      if (item) mark(item, "REUSE", `serves ${capability} (${result.resolution}); DeliveryIQ will use it instead of its own`);
    }
  }

  const classifications = [...classes.values()];
  const summary = {};
  for (const entry of classifications) summary[entry.classification] = (summary[entry.classification] ?? 0) + 1;
  return {
    summary,
    classifications,
    conflicts: conflicts.sort((a, b) => ["high", "medium", "low", "info"].indexOf(a.severity) - ["high", "medium", "low", "info"].indexOf(b.severity)),
    capabilitiesServedByProject: serves,
    launchContextBytes: launchBytes,
  };
}
