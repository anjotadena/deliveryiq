// Read-only inventory of the Claude Code configuration that applies to a repository.
//
// It reports what EXISTS and what the documented Claude Code rules say about when each item is
// loaded. It cannot see the live session, so `status` is derived from those rules, never observed.
// Secrets are never emitted: settings and MCP values are reduced to names, rule strings and the
// base name of a command, and any text that is surfaced passes through the shared redactor.
//
// Documented rules this encodes (https://code.claude.com/docs/en):
//   settings   managed > --settings > settings.local.json > settings.json > user; list keys merge
//   memory     every CLAUDE.md found is concatenated; subdirectory files load on demand
//   rules      .claude/rules/*.md without `paths:` load at launch, with `paths:` only when touched
//   agents     managed > --agents > project > user > plugin; same name: higher wins
//   skills     enterprise > personal > project; plugin skills are namespaced, so they never collide
//   hooks      user, project, local and plugin hooks all run; identical settings handlers run once
//   mcp        local > project > user > plugin; project servers need approval

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir, platform } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { redactText } from "../handoff-state.mjs";
import { parseDocument, toList } from "./frontmatter.mjs";

export const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MAX_FILE_BYTES = 256_000;
const MAX_ENTRIES = 6_000;
const SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", "bin", "obj", "target", "vendor", "coverage", ".venv", "venv", "__pycache__", ".next", ".idea", ".vs"]);
const scrub = (value) => redactText(String(value)).text;
export { scrub };
const sha = (text) => createHash("sha256").update(text).digest("hex");
const posix = (value) => value.split(sep).join("/");

function readText(file) {
  try {
    if (statSync(file).size > MAX_FILE_BYTES) return null;
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function readJson(file) {
  const text = readText(file);
  if (text === null) return { exists: existsSync(file), value: null, error: existsSync(file) ? "unreadable or too large" : null };
  try {
    return { exists: true, value: JSON.parse(text), error: null };
  } catch (error) {
    return { exists: true, value: null, error: `invalid JSON: ${error.message}` };
  }
}

function listDir(directory) {
  try {
    return readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }
}

function managedDirectory() {
  if (platform() === "win32") return "C:\\Program Files\\ClaudeCode";
  if (platform() === "darwin") return "/Library/Application Support/ClaudeCode";
  return "/etc/claude-code";
}

/** Find nested CLAUDE.md files and nested .claude directories, bounded and without following dependency folders. */
export function walkRepository(root) {
  const claudeMd = [];
  const nestedClaudeDirs = [];
  const queue = [{ path: root, depth: 0 }];
  let visited = 0;
  while (queue.length && visited < MAX_ENTRIES) {
    const { path, depth } = queue.shift();
    for (const entry of listDir(path)) {
      visited += 1;
      if (visited >= MAX_ENTRIES) break;
      const full = join(path, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === ".claude" && depth > 0) nestedClaudeDirs.push(full);
        else if (depth < 5 && !SKIP_DIRS.has(entry.name) && !entry.name.startsWith(".")) queue.push({ path: full, depth: depth + 1 });
      } else if (entry.isFile() && (entry.name === "CLAUDE.md" || entry.name === "CLAUDE.local.md") && depth > 0) {
        claudeMd.push(full);
      }
    }
  }
  return { claudeMd, nestedClaudeDirs, truncated: visited >= MAX_ENTRIES };
}

function component(type, scope, file, displayRoot) {
  const text = readText(file);
  const base = { type, scope, path: posix(relative(displayRoot, file)) || file, absolute: file, bytes: 0, lines: 0, sha256: null, frontmatterValid: true, error: null };
  if (text === null) return { ...base, frontmatterValid: false, error: "unreadable or larger than 256 KB" };
  const doc = parseDocument(text);
  const data = doc.data;
  const fallbackName = type === "skill" ? basename(dirname(file)) : basename(file).replace(/\.md$/, "");
  const name = typeof data.name === "string" && data.name ? data.name : fallbackName;
  const item = {
    ...base,
    name,
    description: typeof data.description === "string" ? scrub(data.description).slice(0, 600) : "",
    tools: toList(data.tools ?? data["allowed-tools"]),
    disallowedTools: toList(data.disallowedTools) ?? [],
    model: typeof data.model === "string" ? data.model : null,
    paths: toList(data.paths),
    disableModelInvocation: data["disable-model-invocation"] === true,
    userInvocable: data["user-invocable"] !== false,
    bytes: Buffer.byteLength(text),
    lines: text.split(/\r?\n/).length,
    sha256: sha(text),
    bodySha256: sha(doc.body.trim()),
    bodyPreview: scrub(doc.body.slice(0, 1_200)),
    hasFrontmatter: doc.hasFrontmatter,
  };
  if (type !== "rule" && type !== "command" && !doc.hasFrontmatter) return { ...item, frontmatterValid: false, error: "missing YAML frontmatter" };
  if ((type === "agent" || type === "skill") && !item.description) return { ...item, frontmatterValid: false, error: "missing description (Claude cannot decide when to delegate to it)" };
  return item;
}

function scanClaudeDirectory(directory, scope, displayRoot, out) {
  for (const entry of listDir(join(directory, "agents"))) if (entry.isFile() && entry.name.endsWith(".md")) out.push(component("agent", scope, join(directory, "agents", entry.name), displayRoot));
  for (const entry of listDir(join(directory, "skills"))) {
    const skillFile = join(directory, "skills", entry.name, "SKILL.md");
    if (entry.isDirectory() && existsSync(skillFile)) out.push(component("skill", scope, skillFile, displayRoot));
  }
  for (const entry of listDir(join(directory, "commands"))) if (entry.isFile() && entry.name.endsWith(".md")) out.push(component("command", scope, join(directory, "commands", entry.name), displayRoot));
  const stack = [join(directory, "rules")];
  while (stack.length) {
    const current = stack.pop();
    for (const entry of listDir(current)) {
      if (entry.isDirectory()) stack.push(join(current, entry.name));
      else if (entry.isFile() && entry.name.endsWith(".md")) out.push(component("rule", scope, join(current, entry.name), displayRoot));
    }
  }
}

function settingsSummary(file, scope, displayRoot) {
  const { exists, value, error } = readJson(file);
  const summary = { scope, path: posix(relative(displayRoot, file)) || file, exists, error, keys: [], hooks: [], permissions: { allow: [], deny: [], ask: [] }, defaultMode: null, enabledPlugins: {} };
  if (!value || typeof value !== "object") return summary;
  summary.keys = Object.keys(value);
  const permissions = value.permissions && typeof value.permissions === "object" ? value.permissions : {};
  for (const list of ["allow", "deny", "ask"]) summary.permissions[list] = (Array.isArray(permissions[list]) ? permissions[list] : []).filter((rule) => typeof rule === "string").map((rule) => scrub(rule).slice(0, 200));
  summary.defaultMode = typeof permissions.defaultMode === "string" ? permissions.defaultMode : null;
  if (value.enabledPlugins && typeof value.enabledPlugins === "object") summary.enabledPlugins = Object.fromEntries(Object.entries(value.enabledPlugins).map(([key, on]) => [key, on === true]));
  summary.hooks = extractHooks(value.hooks);
  return summary;
}

export function extractHooks(hooks) {
  const found = [];
  if (!hooks || typeof hooks !== "object") return found;
  for (const [event, groups] of Object.entries(hooks)) {
    for (const group of Array.isArray(groups) ? groups : []) {
      for (const handler of Array.isArray(group?.hooks) ? group.hooks : []) {
        const command = typeof handler?.command === "string" ? handler.command : typeof handler?.prompt === "string" ? "(prompt hook)" : typeof handler?.url === "string" ? "(http hook)" : "";
        found.push({ event, matcher: typeof group.matcher === "string" ? group.matcher : "", type: handler?.type ?? "command", command: scrub(command).slice(0, 300) });
      }
    }
  }
  return found;
}

function mcpServers(file, scope, displayRoot, pick = (value) => value?.mcpServers) {
  const { value } = readJson(file);
  const servers = pick(value);
  if (!servers || typeof servers !== "object") return [];
  return Object.entries(servers).map(([name, spec]) => ({
    name,
    scope,
    source: posix(relative(displayRoot, file)) || file,
    type: spec?.type ?? (spec?.command ? "stdio" : spec?.url ? "http" : "unknown"),
    command: typeof spec?.command === "string" ? basename(spec.command) : null,
    status: scope === "project" ? "needs-approval" : "configured",
  }));
}

function memoryFile(file, scope, displayRoot, loaded) {
  const text = readText(file);
  if (text === null) return null;
  const imports = [...text.matchAll(/(?:^|\s)@([\w./~-][^\s)]*)/g)].map((match) => match[1]).filter((value) => /[./]/.test(value)).slice(0, 10);
  return { scope, path: posix(relative(displayRoot, file)) || file, absolute: file, bytes: Buffer.byteLength(text), lines: text.split(/\r?\n/).length, loaded, imports, sha256: sha(text) };
}

function ownedByManifest(root) {
  for (const name of ["deliveryiq-scaffold.json", "asterweave-scaffold.json"]) {
    const { value } = readJson(join(root, ".claude", name));
    if (value?.artifacts) return { file: `.claude/${name}`, artifacts: new Map(value.artifacts.map((artifact) => [artifact.path, artifact])) };
  }
  return { file: null, artifacts: new Map() };
}

/**
 * @param {string} rootInput repository root
 * @param {{ home?: string, managed?: string|null }} options home overrides the user directory (tests)
 */
export function inventoryConfig(rootInput, { home = homedir(), managed = managedDirectory() } = {}) {
  const root = resolve(rootInput);
  const components = [];
  const memory = [];
  const settings = [];
  const mcp = [];
  const notes = [];

  const userClaude = join(home, ".claude");
  scanClaudeDirectory(userClaude, "user", home, components);
  scanClaudeDirectory(join(root, ".claude"), "project", root, components);
  scanClaudeDirectory(PLUGIN_ROOT, "plugin:deliveryiq", PLUGIN_ROOT, components);

  const { claudeMd, nestedClaudeDirs, truncated } = walkRepository(root);
  if (truncated) notes.push("Repository walk was bounded; deeply nested configuration may be missing from this inventory.");
  for (const directory of nestedClaudeDirs) scanClaudeDirectory(directory, `nested:${posix(relative(root, dirname(directory)))}`, root, components);

  for (const [file, scope, loaded] of [
    [join(managed ?? "", "CLAUDE.md"), "managed", "launch"],
    [join(userClaude, "CLAUDE.md"), "user", "launch"],
    [join(root, "CLAUDE.md"), "project", "launch"],
    [join(root, ".claude", "CLAUDE.md"), "project", "launch"],
    [join(root, "CLAUDE.local.md"), "local", "launch"],
  ]) {
    if (managed === null && scope === "managed") continue;
    const item = existsSync(file) ? memoryFile(file, scope, root, loaded) : null;
    if (item) memory.push(item);
  }
  for (const file of claudeMd) {
    const item = memoryFile(file, "nested", root, "on-demand");
    if (item) memory.push(item);
  }

  for (const [file, scope] of [
    [join(managed ?? "", "managed-settings.json"), "managed"],
    [join(userClaude, "settings.json"), "user"],
    [join(root, ".claude", "settings.json"), "project"],
    [join(root, ".claude", "settings.local.json"), "local"],
  ]) {
    if (managed === null && scope === "managed") continue;
    const summary = settingsSummary(file, scope, scope === "user" ? home : root);
    if (summary.exists) settings.push(summary);
  }

  mcp.push(...mcpServers(join(root, ".mcp.json"), "project", root));
  const userJson = join(home, ".claude.json");
  mcp.push(...mcpServers(userJson, "user", home));
  mcp.push(...mcpServers(userJson, "local", home, (value) => value?.projects?.[root]?.mcpServers ?? value?.projects?.[root.replace(/\\/g, "/")]?.mcpServers));
  mcp.push(...mcpServers(join(PLUGIN_ROOT, ".mcp.json"), "plugin:deliveryiq", PLUGIN_ROOT));

  const manifest = ownedByManifest(root);
  for (const item of components) {
    if (item.scope === "project") {
      const owned = manifest.artifacts.get(item.path);
      item.ownership = owned ? (owned.sha256 === item.sha256 ? "managed" : "managed-drifted") : "user-owned";
    } else if (item.scope === "plugin:deliveryiq") item.ownership = "plugin";
    else item.ownership = item.scope.startsWith("nested:") ? "user-owned" : "personal";
    item.status = componentStatus(item);
  }

  return {
    root,
    managedDirectory: managed,
    components,
    memory,
    settings,
    mcp,
    manifest: manifest.file,
    enabledPlugins: Object.assign({}, ...settings.map((entry) => entry.enabledPlugins)),
    notes: [...notes, "status is derived from documented Claude Code rules; the live session was not observed."],
  };
}

function componentStatus(item) {
  if (!item.frontmatterValid) return "invalid";
  if (item.type === "rule") return item.paths?.length ? "on-demand" : "loaded";
  if (item.type === "skill" || item.type === "command") return item.disableModelInvocation ? "user-invoked-only" : item.scope.startsWith("nested:") ? "on-demand" : "available";
  return "available";
}

export { sha as contentSha };
