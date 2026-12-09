#!/usr/bin/env node

// Idempotent settings-level installer for DeliveryIQ's hooks, for environments where the plugin cannot be
// enabled (the plugin's own hooks/hooks.json is loaded by Claude Code itself and needs no installer).
//
//   install-hooks.mjs install [--settings <file>] [--plugin-root <dir>] [--dry-run]
//   install-hooks.mjs remove  [--settings <file>] [--dry-run]
//   install-hooks.mjs status  [--settings <file>]
//
// The template is the plugin's hooks/hooks.json, so there is one source of truth. Entries owned by
// DeliveryIQ are recognized by their script name and replaced, never appended twice; every other hook,
// permission, environment variable and setting in the file is left exactly as it was. Running it again
// changes nothing. Do not combine it with an enabled DeliveryIQ plugin: both would run the same hooks.

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const OWNED = /scripts[\\/](?:hook-guard|completion-guard|hook-stop-gate|hook-verify-gate|hook-task-state|hook-handoff-reminder)\.mjs/;

export function loadTemplate(pluginRoot) {
  const hooks = JSON.parse(readFileSync(join(pluginRoot, "hooks", "hooks.json"), "utf8")).hooks;
  const root = pluginRoot.replace(/\\/g, "/");
  if (/["`$]/.test(root)) throw new Error(`The plugin path contains a quote, backtick or $, which cannot be placed safely in a hook command: ${root}`);
  // Substituted after parsing, so the path can never alter the JSON structure.
  const visit = (node) => {
    if (typeof node === "string") return node.replaceAll("${CLAUDE_PLUGIN_ROOT}", root);
    if (Array.isArray(node)) return node.map(visit);
    if (node && typeof node === "object") return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, visit(value)]));
    return node;
  };
  return visit(hooks);
}

const isOwned = (hook) => typeof hook?.command === "string" && OWNED.test(hook.command);

function withoutOwned(groups) {
  return (Array.isArray(groups) ? groups : [])
    .map((group) => ({ ...group, hooks: (group.hooks ?? []).filter((hook) => !isOwned(hook)) }))
    .filter((group) => group.hooks.length > 0);
}

export function readSettings(file) {
  if (!existsSync(file)) return {};
  const parsed = JSON.parse(readFileSync(file, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object; refusing to modify it.`);
  return parsed;
}

export function applyInstall(settings, template) {
  const next = { ...settings, hooks: { ...(settings.hooks ?? {}) } };
  for (const [event, groups] of Object.entries(template)) {
    next.hooks[event] = [...withoutOwned(next.hooks[event]), ...groups];
  }
  return next;
}

export function applyRemove(settings) {
  if (!settings.hooks) return settings;
  const next = { ...settings, hooks: {} };
  for (const [event, groups] of Object.entries(settings.hooks)) {
    const kept = withoutOwned(groups);
    if (kept.length) next.hooks[event] = kept;
  }
  if (!Object.keys(next.hooks).length) delete next.hooks;
  return next;
}

export function countOwned(settings) {
  let count = 0;
  for (const groups of Object.values(settings.hooks ?? {})) for (const group of groups) count += (group.hooks ?? []).filter(isOwned).length;
  return count;
}

const serialize = (value) => `${JSON.stringify(value, null, 2)}\n`;

export function run(command, { settingsFile, pluginRoot = resolve(here, ".."), dryRun = false }) {
  const settings = readSettings(settingsFile);
  const before = existsSync(settingsFile) ? readFileSync(settingsFile, "utf8") : null;
  if (command === "status") return { settings: settingsFile, ownedHooks: countOwned(settings) };
  const next = command === "install" ? applyInstall(settings, loadTemplate(pluginRoot)) : applyRemove(settings);
  const after = serialize(next);
  const changed = before === null ? command === "install" : serialize(settings) !== after;
  if (changed && !dryRun) {
    mkdirSync(dirname(settingsFile), { recursive: true });
    // One backup of the user's original file, taken the first time DeliveryIQ modifies it; rollback = restore it.
    const backup = `${settingsFile}.deliveryiq-backup`;
    if (before !== null && !existsSync(backup)) copyFileSync(settingsFile, backup);
    writeFileSync(settingsFile, after);
  }
  return { settings: settingsFile, changed, dryRun, ownedHooks: countOwned(next) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command, ...rest] = process.argv.slice(2);
  const options = {};
  for (let index = 0; index < rest.length; index += 1) {
    if (!rest[index].startsWith("--")) continue;
    const key = rest[index].slice(2);
    options[key] = rest[index + 1] && !rest[index + 1].startsWith("--") ? rest[(index += 1)] : true;
  }
  try {
    if (!["install", "remove", "status"].includes(command)) {
      console.error("Usage: install-hooks.mjs install|remove|status [--settings <file>] [--plugin-root <dir>] [--dry-run]");
      process.exitCode = 2;
    } else {
      const settingsFile = resolve(typeof options.settings === "string" ? options.settings : join(process.cwd(), ".claude", "settings.local.json"));
      const result = run(command, { settingsFile, pluginRoot: typeof options["plugin-root"] === "string" ? resolve(options["plugin-root"]) : resolve(here, ".."), dryRun: Boolean(options["dry-run"]) });
      console.log(JSON.stringify(result, null, 2));
    }
  } catch (error) {
    console.error(`DeliveryIQ install error: ${error.message}`);
    process.exitCode = 1;
  }
}
