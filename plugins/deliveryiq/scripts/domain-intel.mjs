#!/usr/bin/env node
// Domain discovery, task routing and recurrence tracking. Deterministic; reads repository metadata
// only (names and markdown headings), never source contents or business data. Zero dependencies.
//
//   domain-intel.mjs discover [--root .] [--home DIR]
//   domain-intel.mjs route --task "text" [--paths a,b] [--root .] [--home DIR]
//   domain-intel.mjs record <domain> [--root .]     count one task that needed this domain's expertise

import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { readAdapter } from "./claude-config.mjs";
import { resolveCapability } from "./lib/capabilities.mjs";
import { inventoryConfig } from "./lib/config-inventory.mjs";
import { discoverDomains, routeTask, stem } from "./lib/domains.mjs";
import { stateDir } from "./lib/paths.mjs";
import { readJson, writeJsonAtomic } from "./lib/task-store.mjs";

const usageFile = (root) => join(stateDir(root), "domains.json");

export function readUsage(root) {
  const value = readJson(usageFile(root), { version: 1, usage: {} });
  return value?.usage && typeof value.usage === "object" ? value.usage : {};
}

export function recordUse(root, domain) {
  const key = stem(String(domain).toLowerCase());
  if (!/^[a-z0-9]{3,40}$/.test(key)) throw new Error("domain must be a single word of 3-40 letters or digits");
  const usage = readUsage(root);
  usage[key] = { count: (usage[key]?.count ?? 0) + 1, lastAt: new Date().toISOString() };
  writeJsonAtomic(usageFile(root), { version: 1, usage });
  return { domain: key, ...usage[key] };
}

function expertsFrom(inventory) {
  return inventory.components
    .filter((item) => item.type === "agent" && item.frontmatterValid && item.scope !== "plugin:deliveryiq")
    .map((item) => ({ name: item.name, description: item.description, path: item.path, scope: item.scope }));
}

export function discover(root, options = {}) {
  const adapter = readAdapter(root);
  const inventory = inventoryConfig(root, options);
  const counts = Object.fromEntries(Object.entries(readUsage(root)).map(([domain, entry]) => [domain, entry.count]));
  const explicit = adapter?.domains?.experts ?? {};
  const result = discoverDomains(root, { experts: expertsFrom(inventory), ignore: adapter?.domains?.ignore ?? [], recurrence: counts, provisionAfter: adapter?.domains?.provisionAfter ?? 3 });
  for (const entry of result.domains) {
    const configured = explicit[entry.domain];
    if (configured && inventory.components.some((item) => item.type === "agent" && item.name === configured && item.scope !== "plugin:deliveryiq")) {
      entry.coveredBy = [{ name: configured, scope: "project", path: "adapter domains.experts" }, ...entry.coveredBy];
      entry.recommendation = "reuse";
      entry.reason = `adapter maps this domain to ${configured}`;
    }
  }
  return { ...result, inventory };
}

export function route(root, { task, paths = [] }, options = {}) {
  const adapter = readAdapter(root);
  const { domains, inventory } = discover(root, options);
  const plan = routeTask({ task, paths, domains, highRiskPaths: adapter?.autonomy?.highRiskPaths ?? [] });
  plan.capabilities = plan.capabilities.map((entry) => {
    const resolved = resolveCapability(inventory, entry.capability, { adapter });
    return { ...entry, resolution: resolved.resolution, provider: resolved.chosen ? { name: resolved.chosen.name, invokeAs: resolved.chosen.invokeAs, scope: resolved.chosen.scope } : null, warnings: resolved.warnings };
  });
  return plan;
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    if (!argv[index].startsWith("--")) positional.push(argv[index]);
    else if (argv[index + 1] === undefined || argv[index + 1].startsWith("--")) flags[argv[index].slice(2)] = true;
    else flags[argv[index].slice(2)] = argv[++index];
  }
  return { positional, flags };
}

export function runCli(argv = process.argv.slice(2), out = (text) => console.log(text)) {
  const { positional, flags } = parseArgs(argv);
  const [command = "discover", ...rest] = positional;
  const root = resolve(typeof flags.root === "string" ? flags.root : process.cwd());
  const options = typeof flags.home === "string" ? { home: resolve(flags.home), managed: null } : {};
  const print = (value) => out(JSON.stringify(value, null, 2));
  switch (command) {
    case "discover": {
      const { inventory, ...result } = discover(root, options);
      print(result);
      return 0;
    }
    case "route": {
      if (typeof flags.task !== "string" || !flags.task.trim()) throw new Error('route needs --task "<description>"');
      print(route(root, { task: flags.task, paths: typeof flags.paths === "string" ? flags.paths.split(",").map((item) => item.trim()).filter(Boolean) : [] }, options));
      return 0;
    }
    case "record": {
      if (!rest[0]) throw new Error("record needs a domain word");
      print(recordUse(root, rest[0]));
      return 0;
    }
    default:
      out(`Unknown command "${command}". Commands: discover, route, record <domain>.`);
      return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = runCli();
  } catch (error) {
    console.error(`DeliveryIQ domain error: ${error.message}`);
    process.exitCode = 2;
  }
}
