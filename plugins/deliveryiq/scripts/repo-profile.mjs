#!/usr/bin/env node
// Incremental repository profile. A small, regenerable cache (`<state>/profile.json`, gitignored) of
// what DeliveryIQ learned about the repository, split into sections that each carry a fingerprint
// of exactly the files they were derived from. A refresh recomputes only the sections whose inputs
// changed; routine deliveries read the profile instead of re-analyzing the repository.
//
//   repo-profile.mjs refresh [--root .] [--home DIR] [--force]
//   repo-profile.mjs status  [--root .] [--home DIR]      which sections are stale (writes nothing)
//   repo-profile.mjs show    [--root .]                   the stored profile
//
// Fingerprints use file content, never timestamps. Nothing here reads source code or business data:
// inputs are manifests, CI definitions, Claude configuration, directory names and markdown headings.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

import { readAdapter } from "./claude-config.mjs";
import { detectStack } from "./detect-stack.mjs";
import { discover } from "./domain-intel.mjs";
import { auditConfig } from "./lib/config-audit.mjs";
import { inventoryConfig, walkRepository } from "./lib/config-inventory.mjs";
import { LEGACY_STATE_DIR, STATE_DIR, stateDir } from "./lib/paths.mjs";
import { readJson, writeJsonAtomic } from "./lib/task-store.mjs";

const PROFILE_VERSION = 1;
const MANIFESTS = new Set(["package.json", "pyproject.toml", "requirements.txt", "go.mod", "Cargo.toml", "pom.xml", "build.gradle", "build.gradle.kts", "Gemfile", "composer.json", "pubspec.yaml", "Makefile", "Dockerfile", "tsconfig.json", "global.json", "Directory.Build.props", "docker-compose.yml", "docker-compose.yaml", "serverless.yml", "main.tf"]);
const MANIFEST_SUFFIX = /\.(?:csproj|fsproj|sln|gradle|tf)$/i;
const SKIP = new Set([".git", "node_modules", "dist", "build", "bin", "obj", "target", "vendor", "coverage", ".venv", "venv", "__pycache__", ".next"]);
const sha = (text) => createHash("sha256").update(text).digest("hex");

function fileHash(file) {
  try {
    if (statSync(file).size > 256_000) return "large";
    return sha(readFileSync(file));
  } catch {
    return "missing";
  }
}

function list(directory) {
  try {
    return readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** Manifest, lockfile-free build/CI definitions up to depth 3. */
function manifestInputs(root) {
  const found = [];
  const queue = [{ path: root, depth: 0 }];
  let visited = 0;
  while (queue.length && visited < 6_000) {
    const { path, depth } = queue.shift();
    for (const entry of list(path)) {
      visited += 1;
      const full = join(path, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP.has(entry.name) && depth < 3 && (!entry.name.startsWith(".") || entry.name === ".github")) queue.push({ path: full, depth: depth + 1 });
      } else if (MANIFESTS.has(entry.name) || MANIFEST_SUFFIX.test(entry.name) || (/(?:^|[\\/])\.github[\\/]workflows$/.test(path) && /\.ya?ml$/.test(entry.name))) found.push(full);
    }
  }
  return found.sort();
}

function claudeInputs(root, home) {
  const files = [];
  const visit = (directory, skipState) => {
    for (const entry of list(directory)) {
      const full = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (skipState && (entry.name === STATE_DIR || entry.name === LEGACY_STATE_DIR)) continue;
        visit(full, skipState);
      } else if (entry.isFile() && !entry.name.endsWith(".lock")) files.push(full);
    }
  };
  visit(join(root, ".claude"), true);
  for (const name of ["CLAUDE.md", "CLAUDE.local.md", ".mcp.json"]) if (existsSync(join(root, name))) files.push(join(root, name));
  files.push(...walkRepository(root).claudeMd);
  if (home) for (const part of ["agents", "skills", "commands", "rules"]) visit(join(home, ".claude", part), false);
  for (const name of ["CLAUDE.md", "settings.json"]) if (home && existsSync(join(home, ".claude", name))) files.push(join(home, ".claude", name));
  return files.sort();
}

function structureInputs(root) {
  const lines = [];
  for (const entry of list(root)) {
    if (!entry.isDirectory() || SKIP.has(entry.name) || entry.name.startsWith(".")) continue;
    lines.push(entry.name);
    for (const child of list(join(root, entry.name))) if (child.isDirectory() && !SKIP.has(child.name) && !child.name.startsWith(".")) lines.push(`${entry.name}/${child.name}`);
  }
  return lines.sort();
}

/** Domain knowledge files (`docs/domains/**`, two levels): a change there refreshes the domain section. */
function domainKnowledge(root) {
  const found = [];
  for (const entry of list(join(root, "docs", "domains"))) {
    if (entry.isFile()) found.push(`docs/domains/${entry.name}`);
    else if (entry.isDirectory()) for (const child of list(join(root, "docs", "domains", entry.name))) if (child.isFile()) found.push(`docs/domains/${entry.name}/${child.name}`);
  }
  return found.sort().slice(0, 200);
}

const fingerprintOf =(files, display) => sha(files.map((file) => `${display(file)}\0${fileHash(file)}`).join("\n"));

function inputsFor(root, home) {
  const rel = (file) => (file.startsWith(root) ? relative(root, file).split(sep).join("/") : `~/${relative(home, file).split(sep).join("/")}`);
  const adapterText = JSON.stringify(readAdapter(root)?.domains ?? null);
  const config = fingerprintOf(claudeInputs(root, home), rel);
  return {
    stack: fingerprintOf(manifestInputs(root), rel),
    config,
    domains: sha([structureInputs(root).join("\n"), fingerprintOf(["README.md", "docs/README.md", "docs/index.md", ...domainKnowledge(root)].map((name) => join(root, name)), rel), adapterText, config].join("\0")),
  };
}

const SECTIONS = {
  stack: (root) => {
    const { languages, frameworks, packageManagers, commands, warnings } = detectStack(root);
    return { languages, frameworks, packageManagers, commands, warnings };
  },
  config: (root, options) => {
    const report = auditConfig(inventoryConfig(root, options), { adapter: readAdapter(root) });
    return {
      summary: report.summary,
      conflicts: report.conflicts.map(({ kind, severity, confidence, items }) => ({ kind, severity, confidence, items: items.slice(0, 4) })),
      capabilitiesServedByProject: report.capabilitiesServedByProject,
      launchContextBytes: report.launchContextBytes,
    };
  },
  domains: (root, options) => {
    const result = discover(root, options);
    return { scanned: result.scanned, top: result.domains.slice(0, 10).map(({ domain, score, confidence, recommendation, coveredBy }) => ({ domain, score, confidence, recommendation, coveredBy: coveredBy.map((expert) => expert.name) })) };
  },
};

const profileFile = (root) => join(stateDir(root), "profile.json");

export function profileStatus(rootInput, { home = homedir() } = {}) {
  const root = resolve(rootInput);
  const stored = readJson(profileFile(root), null);
  const current = inputsFor(root, home);
  const sections = Object.keys(SECTIONS).map((name) => {
    const previous = stored?.version === PROFILE_VERSION ? stored.sections?.[name] : null;
    return { section: name, state: !previous ? "missing" : previous.fingerprint === current[name] ? "fresh" : "stale" };
  });
  return { profile: profileFile(root), exists: Boolean(stored), sections, fingerprints: current };
}

export function refreshProfile(rootInput, { home = homedir(), managed, force = false } = {}) {
  const started = Date.now();
  const root = resolve(rootInput);
  const options = managed === undefined ? { home } : { home, managed };
  const status = profileStatus(root, { home });
  const stored = readJson(profileFile(root), null);
  const base = stored?.version === PROFILE_VERSION ? stored : { version: PROFILE_VERSION, sections: {} };
  const refreshed = [];
  const reused = [];
  const timings = {};
  for (const { section, state } of status.sections) {
    if (state === "fresh" && !force) {
      reused.push(section);
      continue;
    }
    const begin = Date.now();
    base.sections[section] = { fingerprint: status.fingerprints[section], computedAt: new Date().toISOString(), data: SECTIONS[section](root, options) };
    timings[section] = Date.now() - begin;
    refreshed.push(section);
  }
  if (refreshed.length || !stored) writeJsonAtomic(profileFile(root), { ...base, generatedBy: "deliveryiq", version: PROFILE_VERSION });
  return { profile: profileFile(root), refreshed, reused, timingsMs: timings, durationMs: Date.now() - started };
}

export function runCli(argv = process.argv.slice(2), out = (text) => console.log(text)) {
  const flags = {};
  const positional = [];
  for (let index = 0; index < argv.length; index += 1) {
    if (!argv[index].startsWith("--")) positional.push(argv[index]);
    else if (argv[index + 1] === undefined || argv[index + 1].startsWith("--")) flags[argv[index].slice(2)] = true;
    else flags[argv[index].slice(2)] = argv[++index];
  }
  const root = resolve(typeof flags.root === "string" ? flags.root : process.cwd());
  const home = typeof flags.home === "string" ? resolve(flags.home) : homedir();
  const print = (value) => out(JSON.stringify(value, null, 2));
  switch (positional[0] ?? "status") {
    case "refresh":
      print(refreshProfile(root, { home, managed: typeof flags.home === "string" ? null : undefined, force: Boolean(flags.force) }));
      return 0;
    case "status": {
      const { fingerprints, ...rest } = profileStatus(root, { home });
      print(rest);
      return rest.sections.every((entry) => entry.state === "fresh") ? 0 : 1;
    }
    case "show":
      print(readJson(profileFile(root), null) ?? { exists: false });
      return 0;
    default:
      out("Commands: refresh [--force], status, show.");
      return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = runCli();
  } catch (error) {
    console.error(`DeliveryIQ profile error: ${error.message}`);
    process.exitCode = 2;
  }
}
