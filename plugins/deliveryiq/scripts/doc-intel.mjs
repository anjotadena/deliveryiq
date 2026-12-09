#!/usr/bin/env node
// Documentation sizing, impact and checks for /deliveryiq:doc-coauthoring and the deliver workflow.
// Deterministic, zero dependencies, no network. Reads repository metadata and the documents named;
// writes nothing.
//
//   doc-intel.mjs classify --request "text" [--root .] [--home DIR]
//   doc-intel.mjs impact [--paths a,b | --base <git-ref>] [--root .]
//   doc-intel.mjs check <file...> [--root .]          exit 1 when any document has errors
//   doc-intel.mjs docs [--root .]                      existing documentation inventory

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { readAdapter } from "./claude-config.mjs";
import { discover } from "./domain-intel.mjs";
import { resolveCapability } from "./lib/capabilities.mjs";
import { assessImpact, checkDoc, classifyDocRequest, findDocs } from "./lib/docs.mjs";

/** Classify a request and resolve each reviewer through the repository's own providers first. */
export function classify(root, request, options = {}) {
  const adapter = readAdapter(root);
  const { domains, inventory } = discover(root, options);
  const plan = classifyDocRequest({ request, domains, docs: findDocs(root) });
  const resolveOne = (capability) => {
    // Reviewers are bounded, findings-only assignments: only agents qualify. A skill is a whole workflow
    // (and user-level skills often match on generic words like "review"). The adapter's
    // `capabilities.<name>.agent` still pins a specific project agent.
    const resolved = resolveCapability(inventory, capability, { adapter, types: ["agent"] });
    return { resolution: resolved.resolution, provider: resolved.chosen ? { name: resolved.chosen.name, invokeAs: resolved.chosen.invokeAs, scope: resolved.chosen.scope } : null };
  };
  plan.reviewers = plan.reviewers.map((entry) => ({ ...entry, ...resolveOne(entry.capability) }));
  // Domain experts: an existing project agent covering the domain wins; otherwise a temporary, read-only brief.
  plan.domains = plan.domains.map((entry) => ({ ...entry, expert: entry.coveredBy[0] ?? null, use: entry.coveredBy.length ? "reuse existing expert" : "temporary read-only consultation; do not create an agent for one document" }));
  return plan;
}

function gitLines(root, args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true, timeout: 15_000 });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${(result.stderr || result.error?.message || "").trim().split("\n")[0]}`);
  return result.stdout.split(/\r?\n/).filter(Boolean);
}

/** Changed files: the explicit list, or the branch diff against a base, plus uncommitted work. */
export function changedFiles(root, { paths, base } = {}) {
  if (paths?.length) return paths;
  const files = new Set();
  if (base) {
    if (!/^[\w./@^~-]+$/.test(base) || base.startsWith("-")) throw new Error("--base must be a plain Git ref");
    for (const file of gitLines(root, ["diff", "--name-only", `${base}...HEAD`, "--"])) files.add(file);
  }
  for (const line of gitLines(root, ["status", "--porcelain=v1", "-uall"])) {
    const path = line.slice(3).split(" -> ").pop().replace(/^"|"$/g, "");
    if (path) files.add(path);
  }
  return [...files];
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
  const [command = "", ...rest] = positional;
  const root = resolve(typeof flags.root === "string" ? flags.root : process.cwd());
  const options = typeof flags.home === "string" ? { home: resolve(flags.home), managed: null } : {};
  const print = (value) => out(JSON.stringify(value, null, 2));
  switch (command) {
    case "classify": {
      const request = typeof flags.request === "string" ? flags.request : rest.join(" ");
      if (!request.trim()) throw new Error('classify needs --request "<what to document>"');
      print(classify(root, request, options));
      return 0;
    }
    case "impact": {
      const paths = typeof flags.paths === "string" ? flags.paths.split(",").map((item) => item.trim()).filter(Boolean) : [];
      print(assessImpact(root, { files: changedFiles(root, { paths, base: typeof flags.base === "string" ? flags.base : null }) }));
      return 0;
    }
    case "check": {
      if (!rest.length) throw new Error("check needs at least one document path");
      const results = rest.map((file) => checkDoc(root, file));
      print({ ok: results.every((entry) => entry.errors.length === 0), results });
      return results.every((entry) => entry.errors.length === 0) ? 0 : 1;
    }
    case "docs":
      print(findDocs(root));
      return 0;
    default:
      out(`Unknown command "${command}". Commands: classify, impact, check <file...>, docs.`);
      return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = runCli();
  } catch (error) {
    console.error(`DeliveryIQ doc-intel error: ${error.message}`);
    process.exitCode = 2;
  }
}
