#!/usr/bin/env node
// Repository Claude Code configuration intelligence: inventory, audit, capability resolution,
// ownership/authorization checks. Read-only except `grant`, which records the user's own
// authorization in gitignored local state. Zero dependencies, Node 18+, no shell, no network.
//
//   claude-config.mjs inventory [--root .] [--home DIR]
//   claude-config.mjs audit     [--root .] [--home DIR] [--summary]
//   claude-config.mjs resolve <capability> [--root .] [--home DIR] [--recurrence N]
//   claude-config.mjs authority [--root .]                          effective mode and scope
//   claude-config.mjs authorize --action create|modify|remove --target PATH [--root .]
//   claude-config.mjs grant --mode enhance|optimize --scope create,managed,... [--root .]   (user-invoked only)

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { auditConfig } from "./lib/config-audit.mjs";
import { inventoryConfig } from "./lib/config-inventory.mjs";
import { CAPABILITIES, resolveCapability } from "./lib/capabilities.mjs";
import { MODES, SCOPES, authorize, classifyTarget, effectiveAuthority, writeGrant } from "./lib/ownership.mjs";
import { adapterFile } from "./lib/paths.mjs";

export function readAdapter(root) {
  const file = adapterFile(root);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function manifestArtifacts(root) {
  for (const name of ["deliveryiq-scaffold.json", "asterweave-scaffold.json"]) {
    const file = resolve(root, ".claude", name);
    if (!existsSync(file)) continue;
    try {
      return new Map((JSON.parse(readFileSync(file, "utf8")).artifacts ?? []).map((artifact) => [artifact.path, artifact]));
    } catch {
      return new Map();
    }
  }
  return new Map();
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      positional.push(token);
      continue;
    }
    const key = token.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) flags[key] = true;
    else {
      flags[key] = next;
      index += 1;
    }
  }
  return { positional, flags };
}

function summaryText(report) {
  const lines = [`Components: ${Object.entries(report.summary).map(([key, count]) => `${key} ${count}`).join(", ") || "none found"}`];
  for (const conflict of report.conflicts.filter((entry) => entry.severity !== "info")) lines.push(`[${conflict.severity.toUpperCase()}] ${conflict.kind}: ${conflict.detail}`);
  for (const entry of report.classifications.filter((item) => item.classification !== "KEEP")) lines.push(`${entry.classification.padEnd(11)} ${entry.path} - ${entry.reason}`);
  lines.push(`Always-loaded instruction context: ${report.launchContextBytes} bytes`);
  return lines.join("\n");
}

export function runCli(argv = process.argv.slice(2), out = (text) => console.log(text)) {
  const { positional, flags } = parseArgs(argv);
  const [command = "audit", ...rest] = positional;
  const root = resolve(typeof flags.root === "string" ? flags.root : process.cwd());
  const options = typeof flags.home === "string" ? { home: resolve(flags.home), managed: null } : {};
  const print = (value) => out(JSON.stringify(value, null, 2));
  const adapter = readAdapter(root);

  switch (command) {
    case "inventory": {
      const inventory = inventoryConfig(root, options);
      print({ ...inventory, components: inventory.components.map(({ bodyPreview, absolute, ...item }) => item), memory: inventory.memory.map(({ absolute, ...item }) => item) });
      return 0;
    }
    case "audit": {
      const report = auditConfig(inventoryConfig(root, options), { adapter });
      if (flags.summary) out(summaryText(report));
      else print(report);
      return report.conflicts.some((conflict) => conflict.severity === "high") ? 1 : 0;
    }
    case "resolve": {
      const capability = rest[0];
      if (!capability) {
        print({ capabilities: Object.keys(CAPABILITIES) });
        return 2;
      }
      const recurrence = Number.parseInt(String(flags.recurrence ?? "0"), 10) || 0;
      print(resolveCapability(inventoryConfig(root, options), capability, { adapter, recurrence }));
      return 0;
    }
    case "authority": {
      print(effectiveAuthority(root, adapter));
      return 0;
    }
    case "authorize": {
      const target = flags.target;
      const action = flags.action;
      if (typeof target !== "string" || !["create", "modify", "remove"].includes(action)) throw new Error("authorize needs --action create|modify|remove and --target PATH");
      const decision = authorize({ root, target, action, authority: effectiveAuthority(root, adapter), classification: classifyTarget(root, target, manifestArtifacts(root)) });
      print(decision);
      return decision.allowed ? 0 : 1;
    }
    case "grant": {
      if (!MODES.includes(flags.mode)) throw new Error(`grant needs --mode ${MODES.join("|")}`);
      const scope = typeof flags.scope === "string" ? flags.scope.split(",").map((item) => item.trim()).filter(Boolean) : [];
      print(writeGrant(root, { mode: flags.mode, scope }));
      return 0;
    }
    default:
      out(`Unknown command "${command}". Commands: inventory, audit, resolve <capability>, authority, authorize, grant. Scopes: ${SCOPES.join(", ")}.`);
      return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = runCli();
  } catch (error) {
    console.error(`DeliveryIQ config error: ${error.message}`);
    process.exitCode = 2;
  }
}
