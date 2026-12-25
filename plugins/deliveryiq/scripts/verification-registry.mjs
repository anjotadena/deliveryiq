#!/usr/bin/env node

// Verification registry: discovers a repository's real checks, runs them, and records each result bound
// to the exact code it verified. The gate answers one question deterministically: may this task claim
// completion? Anything that cannot be proven is reported as failed, stale, unavailable or blocked,
// never as passed.
//
// State: .claude/deliveryiq/verification/registry.json plus redacted logs next to it.

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { classifyAction } from "./lib/action-policy.mjs";
import { evaluateCommand } from "./hook-guard.mjs";
import { redactText } from "./handoff-state.mjs";
import { matchesAny } from "./lib/glob-match.mjs";
import { acquireHeavySlot, childEnv, heavySettings, processAlive } from "./lib/heavy-lock.mjs";
import { appendEvent, codeRoot, findRoot, limitsFor, loadConfig, loadContract, now, paths, readJson, sha, writeJsonAtomic } from "./lib/task-store.mjs";
import { adapterFile } from "./lib/paths.mjs";
import { hostname } from "node:os";

export const RESULT_STATUSES = ["passed", "failed", "skipped", "unavailable", "blocked"];
const KEEP_RUNS = 10;
const LOG_LIMIT = 200_000;
const SAFE_COMMAND = /^[\w@%+=:,.\/\\ \-"'~*]+$/;

// ---------------------------------------------------------------------------------------------
// Code fingerprint: a hash of the working tree's content, so a commit of verified code stays verified.

function git(root, args, env = {}) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8", env: { ...process.env, ...env }, timeout: 20_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  return result.status === 0 ? result.stdout.trim() : null;
}

function directorySignature(root) {
  const entries = [];
  const visit = (directory, depth) => {
    if (depth > 8 || entries.length > 5000) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (["node_modules", ".git", "dist", "build", "target", "__pycache__"].includes(entry.name)) continue;
      const path = join(directory, entry.name);
      if (relative(root, path).replace(/\\/g, "/").startsWith(".claude/deliveryiq") || relative(root, path).replace(/\\/g, "/").startsWith(".claude/asterweave")) continue;
      if (entry.isDirectory()) visit(path, depth + 1);
      else if (entry.isFile()) entries.push(`${relative(root, path)}|${statSync(path).size}|${sha(readFileSync(path))}`);
    }
  };
  visit(root, 0);
  return entries.sort().join("\n");
}

export function codeFingerprint(stateRoot) {
  const root = codeRoot(stateRoot);
  const inside = git(root, ["rev-parse", "--is-inside-work-tree"]) === "true";
  if (!inside) return { git: false, head: null, branch: null, clean: null, fingerprint: `dir:${sha(directorySignature(root))}` };
  const head = git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  const branch = git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const exclude = [":(exclude).claude/deliveryiq", ":(exclude).claude/asterweave"];
  const status = spawnSync("git", ["status", "--porcelain", "-z", "--untracked-files=all", "--", ".", ...exclude], { cwd: root, encoding: "utf8", timeout: 20_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  const porcelain = status.status === 0 ? status.stdout : null;
  const clean = porcelain === "";
  const indexPath = git(root, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
  const key = porcelain === null ? null : fingerprintKey(root, head, indexPath, porcelain);
  const cached = key && FINGERPRINTS.get(root);
  if (cached?.key === key) return { git: true, head, branch, clean, fingerprint: `tree:${cached.tree}`, tree: cached.tree };
  const temporary = join(tmpdir(), `deliveryiq-index-${process.pid}-${Date.now()}`);
  let tree = null;
  try {
    if (indexPath && existsSync(indexPath)) copyFileSync(indexPath, temporary);
    const env = { GIT_INDEX_FILE: temporary };
    // `add` rejects an exclude pathspec that names an ignored path, so the state directory is dropped from
    // the temporary index afterwards instead.
    if (git(root, ["add", "-A", "--", "."], env) !== null && git(root, ["rm", "-r", "--cached", "-q", "--ignore-unmatch", "--", ".claude/deliveryiq", ".claude/asterweave"], env) !== null) {
      tree = git(root, ["write-tree"], env);
    }
  } finally {
    rmSync(temporary, { force: true });
  }
  if (!tree) throw new Error("could not compute a working-tree fingerprint (git add/write-tree failed)");
  if (key) FINGERPRINTS.set(root, { key, tree });
  return { git: true, head, branch, clean, fingerprint: `tree:${tree}`, tree };
}

// One full fingerprint per code state in a process: the tree is reused while HEAD, the index file and every
// changed or untracked path (name, size, mtime, ctime) are unchanged. Any doubt (a path that cannot be stat'ed,
// or one modified in the last two seconds) means no key, and the full computation runs.
const FINGERPRINTS = new Map();

function fingerprintKey(root, head, indexPath, porcelain) {
  try {
    const recent = Date.now() - 2000;
    const stamp = (path) => {
      const stat = statSync(path, { bigint: true });
      // Racily clean (as git defines it): a file written in the last moments may change again within the same
      // timestamp tick, so its stamp proves nothing.
      if (Number(stat.mtimeMs) >= recent) throw new Error("recently modified");
      return `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.ino}`;
    };
    const entries = porcelain.split("\0").filter(Boolean);
    const stamps = [];
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      const path = entry.slice(3);
      if (/^[RC]/.test(entry)) index += 1; // the next entry is the rename or copy source
      const full = join(root, path);
      stamps.push(existsSync(full) ? `${path}=${stamp(full)}` : `${path}=gone`);
    }
    return sha([head ?? "", indexPath && existsSync(indexPath) ? stamp(indexPath) : "no-index", porcelain, ...stamps].join("\n"));
  } catch {
    return null;
  }
}

// Dependencies, toolchain pins and configuration that change what a check means, whatever inputs a check
// declares. Lockfiles are named exactly: a broad `*lock*` glob also matched ordinary source files (for
// example a `...BlockCommand` class) and made every scoped check stale on unrelated edits.
export const ALWAYS_INPUTS = [
  "**/package.json", "**/package-lock.json", "**/npm-shrinkwrap.json", "**/yarn.lock", "**/pnpm-lock.yaml", "**/pnpm-workspace.yaml", "**/bun.lock", "**/bun.lockb",
  "**/*.csproj", "**/*.fsproj", "**/*.vbproj", "**/Directory.*.props", "**/Directory.*.targets", "**/packages.lock.json", "**/global.json", "**/NuGet.config", "**/nuget.config",
  "**/pyproject.toml", "**/requirements*.txt", "**/poetry.lock", "**/Pipfile.lock", "**/uv.lock",
  "**/go.mod", "**/go.sum", "**/Cargo.toml", "**/Cargo.lock", "**/rust-toolchain", "**/rust-toolchain.toml",
  "**/pom.xml", "**/build.gradle*", "**/settings.gradle*", "**/gradle.lockfile", "**/gradle/libs.versions.toml",
  "**/composer.json", "**/composer.lock", "**/Gemfile", "**/Gemfile.lock", "**/pubspec.yaml", "**/pubspec.lock", "**/mix.lock",
  "**/.nvmrc", "**/.node-version", "**/.tool-versions", "**/.python-version",
  ".claude/deliveryiq.json", ".claude/asterweave.json",
];

// Identity of what a result means beyond the code: the exact command and the values of the environment
// variables a check declares it depends on (values are hashed, never stored).
export function checkIdentity(definition, env = process.env) {
  const names = Array.isArray(definition?.env) ? [...definition.env].sort() : [];
  const stages = Array.isArray(definition?.stages) ? definition.stages.map((stage) => `stage ${stage.id}: ${stage.command}`) : [];
  return sha([definition?.command ?? "", ...stages, ...names.map((name) => `${name}=${env[name] ?? ""}`)].join("\n")).slice(0, 16);
}

// `ls-tree -r` of a large repository is the expensive part of a scoped fingerprint: list each tree once per process.
const treeListings = new Map();
function treeEntries(root, tree) {
  if (treeListings.has(tree)) return treeListings.get(tree);
  const listing = git(root, ["ls-tree", "-r", tree]);
  const entries = listing === null ? null : listing.split("\n").map((line) => line.match(/^\d+ \w+ ([0-9a-f]+)\t(.+)$/)).filter(Boolean).map((match) => [match[2], match[1]]);
  if (treeListings.size > 8) treeListings.clear();
  treeListings.set(tree, entries);
  return entries;
}

// A check that declares `inputs` is fresh as long as those files, the dependency manifests and its own
// command are unchanged, so an unrelated edit (documentation, another module) does not force a rerun. Anything
// undeclared falls back to the whole-tree fingerprint, which is always safe.
export function scopedFingerprint(root, current, definition) {
  const globs = definition?.inputs;
  if (!current?.git || !current.tree || !Array.isArray(globs) || globs.length === 0) return null;
  const entries = treeEntries(root, current.tree);
  if (entries === null) return null;
  const selected = [];
  for (const [path, blob] of entries) if (matchesAny(globs, path) || matchesAny(ALWAYS_INPUTS, path)) selected.push(path + "\0" + blob);
  return { inputs: [...globs].sort(), fingerprint: "scoped:" + sha([definition.command, ...selected.sort()].join("\n")) };
}

/** Files that differ between two recorded tree fingerprints (`tree:<sha>`), or null when it cannot be told. */
export function changedBetween(stateRoot, fromFingerprint, toFingerprint) {
  const from = String(fromFingerprint ?? "").match(/^tree:([0-9a-f]+)$/)?.[1];
  const to = String(toFingerprint ?? "").match(/^tree:([0-9a-f]+)$/)?.[1];
  if (!from || !to) return null;
  if (from === to) return [];
  const output = git(codeRoot(stateRoot), ["diff", "--name-only", "-z", from, to]);
  return output === null ? null : output.split("\0").filter(Boolean);
}

// ---------------------------------------------------------------------------------------------
// Discovery: checks come from repository evidence, never from a hardcoded stack.

const KIND_BY_SCRIPT = [
  [/^build$/, "build"],
  [/^(?:lint|eslint)(?::.*)?$/, "lint"],
  [/^(?:typecheck|type-check|check-types|tsc)$/, "typecheck"],
  [/^(?:test|test:unit|unit|test-unit)$/, "unit"],
  [/^(?:test:integration|integration|test:int|test-integration)$/, "integration"],
  [/^(?:test:e2e|e2e|e2e:ci|test-e2e)$/, "e2e"],
  [/^(?:audit|security|sast|test:security)$/, "security"],
  [/^(?:format:check|prettier:check|check:format)$/, "format"],
];

export function inferKind(name) {
  for (const [pattern, kind] of KIND_BY_SCRIPT) if (pattern.test(name)) return kind;
  if (/unit/.test(name)) return "unit";
  if (/integration/.test(name)) return "integration";
  if (/e2e/.test(name)) return "e2e";
  if (/lint/.test(name)) return "lint";
  if (/build/.test(name)) return "build";
  if (/type/.test(name)) return "typecheck";
  if (/secur|audit|scan/.test(name)) return "security";
  if (/test/.test(name)) return "unit";
  return "other";
}

const slug = (value) => String(value).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "check";
const readText = (root, name) => {
  try {
    return readFileSync(join(root, name), "utf8");
  } catch {
    return null;
  }
};

function topLevelFiles(root) {
  try {
    return readdirSync(root);
  } catch {
    return [];
  }
}

export function discoverChecks(stateRoot) {
  const root = codeRoot(stateRoot);
  const found = [];
  const add = (id, kind, command, source) => {
    if (!found.some((check) => check.id === id)) found.push({ id, kind, command, source, tool: command.split(/\s+/)[0], required: false });
  };
  const files = topLevelFiles(root);

  const pkg = readText(root, "package.json");
  if (pkg) {
    try {
      const scripts = JSON.parse(pkg).scripts ?? {};
      const runner = files.includes("pnpm-lock.yaml") ? "pnpm" : files.includes("yarn.lock") ? "yarn" : files.includes("bun.lockb") || files.includes("bun.lock") ? "bun" : "npm";
      for (const name of Object.keys(scripts)) {
        const kind = KIND_BY_SCRIPT.find(([pattern]) => pattern.test(name))?.[1];
        if (!kind) continue;
        add(slug(name), kind, runner === "npm" && name === "test" ? "npm test" : `${runner} run ${name}`, `package.json#scripts.${name}`);
      }
    } catch {
      // An unparsable package.json yields no checks rather than a fabricated one.
    }
  }

  const pyproject = readText(root, "pyproject.toml") ?? "";
  const setupCfg = readText(root, "setup.cfg") ?? "";
  if (files.includes("pytest.ini") || files.includes("tox.ini") || /\[tool\.pytest|\[pytest\]/.test(pyproject) || /\[tool:pytest\]/.test(setupCfg) || files.includes("conftest.py")) {
    add("pytest", "unit", "pytest", files.includes("pytest.ini") ? "pytest.ini" : "pyproject.toml");
  }
  if (/\[tool\.ruff/.test(pyproject) || files.includes("ruff.toml") || files.includes(".ruff.toml")) add("ruff", "lint", "ruff check .", "ruff configuration");
  if (/\[tool\.mypy/.test(pyproject) || files.includes("mypy.ini")) add("mypy", "typecheck", "mypy .", "mypy configuration");

  if (files.includes("Cargo.toml")) {
    add("cargo-build", "build", "cargo build", "Cargo.toml");
    add("cargo-test", "unit", "cargo test", "Cargo.toml");
    add("cargo-clippy", "lint", "cargo clippy", "Cargo.toml");
  }
  if (files.includes("go.mod")) {
    add("go-build", "build", "go build ./...", "go.mod");
    add("go-vet", "lint", "go vet ./...", "go.mod");
    add("go-test", "unit", "go test ./...", "go.mod");
  }
  if (files.some((name) => /\.(?:sln|slnx|csproj)$/.test(name))) {
    add("dotnet-build", "build", "dotnet build", "solution or project file");
    add("dotnet-test", "unit", "dotnet test", "solution or project file");
  }
  if (files.includes("pom.xml")) add("maven-verify", "unit", "mvn -B verify", "pom.xml");
  if (files.some((name) => /^build\.gradle(?:\.kts)?$/.test(name))) add("gradle-test", "unit", files.includes("gradlew") ? "./gradlew test" : "gradle test", "build.gradle");
  const composer = readText(root, "composer.json");
  if (composer) {
    try {
      const scripts = JSON.parse(composer).scripts ?? {};
      for (const name of Object.keys(scripts)) if (KIND_BY_SCRIPT.some(([pattern]) => pattern.test(name))) add(`composer-${slug(name)}`, inferKind(name), `composer run ${name}`, `composer.json#scripts.${name}`);
    } catch {
      // ignored, as above
    }
  }
  const pubspec = readText(root, "pubspec.yaml");
  if (pubspec) {
    const flutter = /\bflutter:/.test(pubspec);
    add(flutter ? "flutter-test" : "dart-test", "unit", flutter ? "flutter test" : "dart test", "pubspec.yaml");
    add(flutter ? "flutter-analyze" : "dart-analyze", "lint", flutter ? "flutter analyze" : "dart analyze", "pubspec.yaml");
  }
  const makefile = readText(root, "Makefile");
  if (makefile) {
    for (const target of ["test", "lint", "build", "check"]) {
      if (new RegExp(`^${target}\\s*:`, "m").test(makefile)) add(`make-${target}`, inferKind(target === "check" ? "lint" : target), `make ${target}`, "Makefile");
    }
  }
  return found;
}

// Adapter gates are the repository's own required checks (existing .claude/deliveryiq.json contract).
export function adapterGates(root) {
  const gates = loadConfig(root).qualityGates?.required;
  if (!Array.isArray(gates)) return [];
  return gates.filter((gate) => gate && typeof gate.id === "string" && typeof gate.command === "string").map((gate) => ({
    id: gate.id,
    kind: inferKind(gate.id),
    command: gate.command.trim(),
    source: `.claude/deliveryiq.json#qualityGates.${gate.id}`,
    tool: gate.command.trim().split(/\s+/)[0],
    timeoutSeconds: gate.timeoutSeconds,
    inputs: Array.isArray(gate.inputs) && gate.inputs.every((glob) => typeof glob === "string") ? gate.inputs : undefined,
    env: Array.isArray(gate.env) && gate.env.every((name) => typeof name === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) ? gate.env : undefined,
    // The repository's broad merge gate: required once on the final head, not on every intermediate head.
    final: gate.final === true,
    // Ordered parts of one gate: all must pass; the part that failed last runs first next time.
    stages: Array.isArray(gate.stages) && gate.stages.length && gate.stages.every((stage) => stage && typeof stage.id === "string" && typeof stage.command === "string")
      ? gate.stages.map((stage) => ({ id: stage.id, command: stage.command.trim(), ...(stage.timeoutSeconds ? { timeoutSeconds: stage.timeoutSeconds } : {}) }))
      : undefined,
    required: true,
  }));
}

export const STAGES = ["per-head", "final"];

export function loadRegistry(root) {
  const registry = readJson(paths(root).registry, null) ?? {};
  return { schemaVersion: 1, checks: {}, results: {}, regressions: {}, baselines: {}, preexisting: {}, ...registry };
}

function saveRegistry(root, registry) {
  writeJsonAtomic(paths(root).registry, registry);
}

function safeContract(root) {
  try {
    return loadContract(root);
  } catch {
    return null; // a damaged contract is reported by the gate itself
  }
}

// Adapter gates win, then manually registered checks, then discovered ones. A check that declares no inputs
// inherits the inputs of the acceptance criteria mapped to it, when every such criterion declares some; a
// check whose dependencies are not known keeps the whole-tree fingerprint (always safe).
export function checkDefinitions(root, registry = loadRegistry(root), contract = safeContract(root)) {
  const defs = new Map();
  for (const check of discoverChecks(root)) defs.set(check.id, check);
  for (const check of Object.values(registry.checks)) defs.set(check.id, { ...check, required: false });
  for (const check of adapterGates(root)) defs.set(check.id, check);
  const inherited = new Map();
  for (const criterion of contract?.criteria ?? []) {
    for (const id of criterion.checks ?? []) {
      const globs = Array.isArray(criterion.inputs) && criterion.inputs.length ? criterion.inputs : null;
      const previous = inherited.get(id);
      inherited.set(id, previous === null || !globs ? null : [...(previous ?? []), ...globs]);
    }
  }
  for (const [id, globs] of inherited) {
    const definition = defs.get(id);
    if (definition && !definition.inputs?.length && globs?.length) defs.set(id, { ...definition, inputs: [...new Set(globs)].slice(0, 40), inputsFrom: "criteria" });
  }
  return defs;
}

/** Required check ids. The per-head stage leaves out adapter gates marked `final`; the final stage has them all. */
export function requiredCheckIds(root, contract, defs = checkDefinitions(root), { stage = "final" } = {}) {
  const ids = new Set([...defs.values()].filter((check) => check.required && (stage === "final" || !check.final)).map((check) => check.id));
  for (const id of contract?.requiredChecks ?? []) ids.add(id);
  for (const criterion of contract?.criteria ?? []) for (const id of criterion.checks ?? []) ids.add(id);
  if (contract?.bugfix?.regressionCheck) ids.add(contract.bugfix.regressionCheck);
  return [...ids];
}

/**
 * Whether the latest result of a check still proves the current code: same identity (command, declared
 * environment), and the same whole tree or the same declared inputs. Returns { fresh, freshBy }.
 */
export function resultFreshness(root, latest, definition, current, env = process.env) {
  if (!latest || !definition || !current) return { fresh: false, freshBy: null };
  const identity = latest.revision?.identity;
  if (identity ? identity !== checkIdentity(definition, env) : latest.command !== null && latest.command !== redactText(definition.command).text) {
    return { fresh: false, freshBy: null, reason: "the check's command or environment changed" };
  }
  if (latest.revision?.fingerprint === current.fingerprint) return { fresh: true, freshBy: "tree" };
  if (latest.revision?.scoped) {
    const scoped = scopedFingerprint(root, current, definition);
    if (scoped && scoped.fingerprint === latest.revision.scoped && JSON.stringify(scoped.inputs) === JSON.stringify(latest.revision.scopedInputs)) return { fresh: true, freshBy: "declared-inputs" };
  }
  return { fresh: false, freshBy: null };
}

// ---------------------------------------------------------------------------------------------
// Running a check

function tokenize(command) {
  const tokens = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const match of command.matchAll(pattern)) tokens.push(match[1] ?? match[2] ?? match[3]);
  return tokens;
}

export function resolveExecutable(tool, env = process.env, base = process.cwd()) {
  const extensions = process.platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").concat([""]) : [""];
  if (/[\\/]/.test(tool)) return existsSync(resolve(base, tool)) ? resolve(base, tool) : null;
  for (const directory of String(env.PATH ?? env.Path ?? "").split(delimiter)) {
    if (!directory) continue;
    for (const extension of extensions) {
      const candidate = join(directory, tool + extension);
      try {
        if (statSync(candidate).isFile()) return candidate;
      } catch {
        // not in this directory
      }
    }
  }
  return null;
}

function normalizedFailure(output) {
  return output.split(/\r?\n/).filter((line) => line.trim()).slice(-20).join("\n")
    // Only noise is removed (hashes, durations, timestamps). File names and counts stay, so a new failing
    // test or a larger failure count is a different signature.
    .replace(/\b[0-9a-f]{12,40}\b/gi, "H").replace(/\b\d+(?:\.\d+)?\s?(?:ms|s|sec|seconds)\b/gi, "T").replace(/\d{4}-\d{2}-\d{2}[T ][\d:.]+Z?/g, "D");
}

function sandboxCheck(command) {
  if (!command || !SAFE_COMMAND.test(command)) return "the command contains shell control syntax or characters that are not allowed in a verification check; wrap it in a reviewed repository script";
  const guard = evaluateCommand(command);
  if (guard.blocked) return `the command is blocked by the destructive-operation guard (${guard.reason})`;
  const actions = classifyAction(command);
  if (actions.length) return `the command performs an external action (${actions[0].category}), which a verification check must not do`;
  return null;
}

/** The order a staged gate runs in: the stage that failed last first, then the others as declared. */
export function stageOrder(root, id, definition) {
  const failed = (loadRegistry(root).results[id] ?? []).at(-1)?.failedStage;
  const first = definition.stages.find((stage) => stage.id === failed);
  return first ? [first, ...definition.stages.filter((stage) => stage !== first)] : definition.stages;
}

// A staged gate is one check: each stage runs through the same sandbox, lock and timeout as any check, it stops at
// the first failing stage, and it passes only when every stage passed on this run.
function runStaged(root, id, definition, options) {
  const startedAt = now();
  const started = Date.now();
  const stages = [];
  let last = null;
  let firstRevision = null;
  for (const stage of stageOrder(root, id, definition)) {
    const single = { ...definition, command: stage.command, stages: undefined, timeoutSeconds: stage.timeoutSeconds ?? definition.timeoutSeconds };
    last = runCheck(root, id, { ...options, defs: new Map([[id, single]]) });
    firstRevision ??= last.revision;
    stages.push({ id: stage.id, status: last.status, durationMs: last.durationMs, ...(last.logRef ? { logRef: last.logRef } : {}) });
    if (last.status !== "passed") break;
  }
  const failed = last.status !== "passed" ? stages.at(-1).id : null;
  return {
    ...last,
    command: redactText(definition.command).text,
    startedAt,
    durationMs: Date.now() - started,
    revision: { ...last.revision, identity: checkIdentity(definition, options.env ?? process.env), modifiedTree: last.revision.fingerprint !== firstRevision.fingerprint || Boolean(last.revision.modifiedTree) },
    stages,
    ...(failed ? { failedStage: failed, summary: `stage ${failed}: ${last.summary}`, signature: last.signature ? `${id}/${failed}:${last.signature.split(":").pop()}` : null } : {}),
  };
}

export function runCheck(root, id, { phase = "verify", env = process.env, defs = checkDefinitions(root) } = {}) {
  const definition = defs.get(id);
  if (Array.isArray(definition?.stages) && definition.stages.length) return runStaged(root, id, definition, { phase, env, defs });
  const limits = limitsFor(root, env);
  const startedAt = now();
  const started = Date.now();
  const revision = codeFingerprint(root);
  const base = {
    id,
    command: definition ? redactText(definition.command).text : null,
    cwd: ".",
    phase,
    startedAt,
    revision: { head: revision.head, branch: revision.branch, clean: revision.clean, fingerprint: revision.fingerprint, ...(definition ? { identity: checkIdentity(definition, env) } : {}) },
    exitCode: null,
    signature: null,
    summary: "",
    logRef: null,
    reason: null,
  };
  const finish = (status, extra = {}) => ({ ...base, status, endedAt: now(), durationMs: Date.now() - started, ...extra });

  if (!definition) return finish("blocked", { reason: `no check named ${id}; discover or register it first` });
  const unsafe = sandboxCheck(definition.command);
  if (unsafe) return finish("blocked", { reason: unsafe });
  const tokens = tokenize(definition.command);
  const executable = resolveExecutable(tokens[0], env, codeRoot(root));
  if (!executable) return finish("unavailable", { reason: `required tool "${tokens[0]}" is not installed or not on PATH` });

  const viaShell = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(executable);
  // cmd.exe re-parses its command line: refuse arguments it would expand or split differently.
  if (viaShell && tokens.slice(1).some((token) => /[%!\s]/.test(token))) {
    return finish("blocked", { reason: "a .cmd/.bat tool cannot take arguments containing spaces, % or ! (cmd.exe would re-interpret them)" });
  }
  const timeoutSeconds = definition.timeoutSeconds ?? limits.checkTimeoutSeconds;
  // One machine-wide heavy-job slot per check: parallel sessions and worktrees take turns instead of running
  // out of memory together. A busy lock is waited on for the lock wait or the check's own timeout, whichever is
  // longer (a queued check is not a failed one, and no repository wrapper should have to retry it), never forever,
  // and never counted as a pass.
  const settings = heavySettings(loadConfig(root), env);
  const waitSeconds = Math.max(settings.waitSeconds, timeoutSeconds);
  const lease = acquireHeavySlot({ label: `${id} (${definition.command})`, root: codeRoot(root), settings, env, waitSeconds, leaseSeconds: timeoutSeconds + 300 });
  if (!lease.acquired) {
    const holders = lease.holders.map((holder) => `${holder.label} pid ${holder.pid}`).join("; ");
    return finish("blocked", { reason: `heavy-job lock stayed busy for ${waitSeconds}s (${holders || "holder unknown"}); nothing was run` });
  }
  let spawned;
  try {
    spawned = spawnSync(viaShell ? `"${executable}" ${tokens.slice(1).join(" ")}` : executable, viaShell ? [] : tokens.slice(1), {
      cwd: codeRoot(root),
      encoding: "utf8",
      shell: viaShell,
      timeout: timeoutSeconds * 1000,
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
      env: { CI: "true", ...childEnv(lease, env), NoDefaultCurrentDirectoryInExePath: "1" },
    });
  } finally {
    lease.release();
  }
  if (spawned.error && spawned.error.code === "ENOENT") return finish("unavailable", { reason: `could not start "${tokens[0]}" (${spawned.error.code})` });
  const output = `${spawned.stdout ?? ""}${spawned.stderr ?? ""}`;
  const redacted = redactText(output.length > LOG_LIMIT ? output.slice(-LOG_LIMIT) : output).text;
  const logDirectory = paths(root).logs;
  mkdirSync(logDirectory, { recursive: true });
  const logName = `${slug(id)}-${phase}-${startedAt.replace(/[:.]/g, "-")}.log`;
  writeFileSync(join(logDirectory, logName), `$ ${base.command}\n# exit ${spawned.status ?? spawned.signal}\n${redacted}`, { mode: 0o600 });
  const timedOut = spawned.error?.code === "ETIMEDOUT";
  // Ended by a signal without our timeout: usually the OS reclaiming memory. Reported as such, never as a pass.
  const killed = !timedOut && spawned.status === null;
  const status = !timedOut && spawned.status === 0 ? "passed" : "failed";
  const tail = redacted.split(/\r?\n/).filter((line) => line.trim()).slice(-4).join(" | ").slice(0, 400);
  // A check may write into the tree (reports, caches, lockfiles). Bind the result to the tree as the run left
  // it, and say so, so such a check can be fresh afterwards; an edit made later still invalidates it.
  const after = codeFingerprint(root);
  return finish(status, {
    revision: { ...base.revision, fingerprint: after.fingerprint, modifiedTree: after.fingerprint !== revision.fingerprint, ...scopedRevision(root, after, definition) },
    exitCode: spawned.status,
    summary: timedOut ? `timed out after ${timeoutSeconds}s${tail ? `: ${tail}` : ""}` : killed ? `killed by ${spawned.signal ?? "the system"} (possibly out of memory)${tail ? `: ${tail}` : ""}` : tail,
    reason: timedOut ? "timeout" : killed ? "killed" : null,
    ...(killed ? { killed: true } : {}),
    ...(lease.waitedMs > 1000 ? { lockWaitMs: lease.waitedMs } : {}),
    signature: status === "failed" ? `${id}:${sha(normalizedFailure(redacted)).slice(0, 12)}` : null,
    logRef: `.claude/deliveryiq/verification/logs/${logName}`,
  });
}

function scopedRevision(root, after, definition) {
  const scoped = scopedFingerprint(root, after, definition);
  return scoped ? { scoped: scoped.fingerprint, scopedInputs: scoped.inputs } : {};
}

function record(root, run) {
  const registry = loadRegistry(root);
  run.contractId = loadContract(root)?.contractId ?? null;
  if (run.phase === "before-fix") registry.regressions[run.id] = { before: run };
  else if (run.phase === "baseline") {
    registry.baselines[run.id] = run;
    if (run.status === "failed") registry.preexisting[run.id] = { signature: run.signature, runAt: run.endedAt, logRef: run.logRef, head: run.revision.head };
    else delete registry.preexisting[run.id];
  } else {
    registry.results[run.id] = [...(registry.results[run.id] ?? []), run].slice(-KEEP_RUNS);
  }
  saveRegistry(root, registry);
  try {
    appendEvent(root, { type: run.killed ? "job.killed" : "check.completed", check: run.id, phase: run.phase, status: run.status, durationMs: run.durationMs, ...(run.lockWaitMs ? { lockWaitMs: run.lockWaitMs } : {}), ...(run.signature ? { signature: run.signature } : {}) });
  } catch {
    // The ledger is telemetry; a result that was recorded stays recorded.
  }
  return run;
}

export function executeCheck(root, id, options = {}) {
  if (options.phase === "baseline") {
    const fingerprint = codeFingerprint(root);
    if (fingerprint.clean !== true) throw new Error("A baseline run must start from a clean worktree so its failure is attributable to the existing code. Stash nothing; run it before editing.");
  }
  return record(root, runCheck(root, id, options));
}

export function skipCheck(root, id, reason) {
  if (!reason || !String(reason).trim()) throw new Error("--reason is required to skip a check.");
  const fingerprint = codeFingerprint(root);
  return record(root, {
    id, command: null, cwd: ".", phase: "verify", startedAt: now(), endedAt: now(), durationMs: 0, status: "skipped", exitCode: null,
    revision: { head: fingerprint.head, branch: fingerprint.branch, clean: fingerprint.clean, fingerprint: fingerprint.fingerprint },
    signature: null, summary: "", logRef: null, reason: redactText(String(reason).trim()).text,
  });
}

function parseInputs(value) {
  if (value === undefined || value === null || value === true) return undefined;
  const globs = (Array.isArray(value) ? value : String(value).split(",")).map((glob) => String(glob).trim()).filter(Boolean);
  if (globs.length > 20 || globs.some((glob) => glob.length > 200 || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(glob) || /^(?:[A-Za-z]:)?[\\/]/.test(glob))) throw new Error("--inputs takes at most 20 repository-relative globs.");
  return globs.length ? globs : undefined;
}

export function registerCheck(root, { id, command, kind, timeoutSeconds, inputs }) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id ?? "")) throw new Error("--id must be kebab-case.");
  if (discoverChecks(root).some((check) => check.id === id) || adapterGates(root).some((check) => check.id === id)) {
    throw new Error(`Refusing to register ${id}: it would shadow a check discovered from the project or defined by the adapter.`);
  }
  const problem = sandboxCheck(command);
  if (problem) throw new Error(`Refusing to register ${id}: ${problem}.`);
  const registry = loadRegistry(root);
  registry.checks[id] = { id, command: command.trim(), kind: kind || inferKind(id), source: "registered", tool: command.trim().split(/\s+/)[0], timeoutSeconds: timeoutSeconds ? Number(timeoutSeconds) : undefined, inputs: parseInputs(inputs) };
  saveRegistry(root, registry);
  return registry.checks[id];
}

// ---------------------------------------------------------------------------------------------
// The gate

export function evaluateGate(root, { env = process.env, stage = "final", current = null } = {}) {
  try {
    if (!STAGES.includes(stage)) throw new Error(`unknown gate stage ${stage}`);
    return evaluate(root, env, stage, current);
  } catch (error) {
    // The gate must fail visibly when it cannot do its job; it never reports success from a failure.
    return { verdict: "error", completionAllowed: false, error: error.message, reasons: [`verification gate error: ${error.message}`], checks: [], criteria: [], preexisting: [], signature: "gate-error", stage };
  }
}

// A verdict depends only on the code, the recorded results, the contract's proof requirements and the
// adapter. When none of them changed, the previous verdict is returned without re-reading the tree, so
// graph nodes and the Stop hook can ask as often as they like.
function verdictKey(root, stage, current, env) {
  const contract = loadContract(root);
  const read = (file) => {
    try {
      return sha(readFileSync(file));
    } catch {
      return "none";
    }
  };
  const proof = contract ? JSON.stringify([contract.contractId, contract.requiredChecks, contract.criteria, contract.bugfix, contract.degradedAccepted]) : "none";
  const envNames = [...checkDefinitions(root, loadRegistry(root), contract).values()].flatMap((check) => check.env ?? []);
  return sha([stage, current.fingerprint, read(paths(root).registry), read(adapterFile(root)), proof, ...envNames.map((name) => `${name}=${env[name] ?? ""}`)].join("|"));
}

function evaluate(root, env, stage, known) {
  const current = known ?? codeFingerprint(root);
  const cacheFile = join(paths(root).dir, "verification", "gate-cache.json");
  const key = verdictKey(root, stage, current, env);
  const cached = readJsonQuiet(cacheFile)?.[stage];
  if (cached?.key === key && cached.verdict) return { ...cached.verdict, cached: true };
  const verdict = computeVerdict(root, env, stage, current);
  try {
    writeJsonAtomic(cacheFile, { ...(readJsonQuiet(cacheFile) ?? {}), [stage]: { key, at: now(), verdict } });
  } catch {
    // A cache that cannot be written only costs speed.
  }
  return verdict;
}

function readJsonQuiet(file) {
  try {
    return readJson(file, null);
  } catch {
    return null;
  }
}

function computeVerdict(root, env, stage, current) {
  const contract = loadContract(root);
  const registry = loadRegistry(root);
  const defs = checkDefinitions(root, registry, contract);
  const required = requiredCheckIds(root, contract, defs, { stage });
  const reasons = [];
  const checks = [];
  const preexisting = [];
  let degraded = false;
  let failing = false;

  for (const id of required) {
    const latest = (registry.results[id] ?? []).at(-1);
    const entry = { id, status: "missing", fresh: null, reason: null, runAt: null, logRef: null };
    if (!defs.has(id)) {
      entry.reason = "no such check is defined or discoverable";
      reasons.push(`${id}: ${entry.reason}`);
      failing = true;
    } else if (!latest) {
      entry.reason = "never run";
      reasons.push(`${id}: never run — run \`verification-registry.mjs run ${id}\``);
      failing = true;
    } else {
      entry.status = latest.status;
      entry.runAt = latest.endedAt;
      entry.logRef = latest.logRef;
      // Fresh = same command/environment and same tree, or the same declared inputs unchanged.
      const freshness = resultFreshness(root, latest, defs.get(id), current, env);
      entry.fresh = freshness.fresh;
      if (freshness.freshBy === "declared-inputs") entry.freshBy = "declared-inputs";
      entry.reason = latest.reason ?? (latest.status === "failed" ? latest.summary : null);
      if (!entry.fresh) {
        entry.reason = freshness.reason ?? "code changed since this result";
        reasons.push(`${id}: stale — ${freshness.reason ?? "the code changed"} after the last ${latest.status} run; re-run it`);
        failing = true;
      } else if (latest.status === "failed") {
        const known = registry.preexisting[id];
        const linked = (contract?.criteria ?? []).some((criterion) => criterion.checks.includes(id)) || contract?.bugfix?.regressionCheck === id;
        if (known && known.signature === latest.signature && !linked) {
          preexisting.push({ id, signature: known.signature, logRef: known.logRef, head: known.head });
          entry.status = "failed-preexisting";
        } else {
          reasons.push(`${id}: FAILED${latest.summary ? ` — ${latest.summary}` : ""}`);
          failing = true;
        }
      } else if (latest.status === "unavailable") {
        reasons.push(`${id}: unavailable — ${latest.reason}`);
        degraded = true;
      } else if (latest.status === "blocked") {
        reasons.push(`${id}: blocked — ${latest.reason}`);
        failing = true;
      } else if (latest.status === "skipped") {
        reasons.push(`${id}: skipped (${latest.reason}) — a skipped required check proves nothing`);
        failing = true;
      }
    }
    checks.push(entry);
  }

  const byId = new Map(checks.map((check) => [check.id, check]));
  const criteria = (contract?.criteria ?? []).map((criterion) => {
    const states = criterion.checks.map((id) => byId.get(id));
    const satisfied = !criterion.waived && criterion.checks.length > 0 && states.every((check) => check?.status === "passed" && check.fresh);
    if (!criterion.checks.length && !criterion.waived) {
      reasons.push(`${criterion.id}: no check is mapped to this acceptance criterion (map one, or waive it with a reason)`);
      failing = true;
    }
    return { id: criterion.id, satisfied, waived: criterion.waived, checks: criterion.checks };
  });

  if (contract?.bugfix && contract.bugfix.regressionCheck && !contract.bugfix.waived) {
    const before = registry.regressions[contract.bugfix.regressionCheck]?.before;
    if (!before || before.status !== "failed" || before.contractId !== contract.contractId) {
      reasons.push(`regression check ${contract.bugfix.regressionCheck} has no recorded failing run before the fix (run it with --phase before-fix against the unfixed code, or waive it with a reason)`);
      failing = true;
    }
  } else if (contract?.bugfix && !contract.bugfix.regressionCheck && !contract.bugfix.waived) {
    reasons.push("bugfix contract names no regression check (set regressionCheck, or waive it with a reason)");
    failing = true;
  }

  if (!required.length) {
    degraded = true;
    reasons.push("no required verification checks exist: none discovered from project configuration and none mapped to the acceptance criteria");
  }

  const accepted = Boolean(contract?.degradedAccepted);
  const verdict = failing ? "fail" : degraded ? "degraded" : "pass";
  const bad = checks.filter((check) => !(check.status === "passed" && check.fresh)).map((check) => `${check.id}:${check.status}:${check.fresh}`).sort().join(",");
  return {
    verdict,
    completionAllowed: verdict === "pass" || (verdict === "degraded" && accepted),
    reasons,
    checks,
    criteria,
    preexisting,
    fingerprint: current.fingerprint,
    stage,
    signature: sha(`${verdict}|${bad}|${reasons.length}`).slice(0, 12),
  };
}

// ---------------------------------------------------------------------------------------------
// Running the required set: only what is not already proven

/** Required checks whose latest result does not prove the current code; fresh passes are reused. */
export function planRequiredRun(root, { stage = "per-head", all = false, env = process.env, current = codeFingerprint(root) } = {}) {
  const contract = loadContract(root);
  const registry = loadRegistry(root);
  const defs = checkDefinitions(root, registry, contract);
  const ids = requiredCheckIds(root, contract, defs, { stage });
  const run = [];
  const reused = [];
  for (const id of ids) {
    const latest = (registry.results[id] ?? []).at(-1);
    // Failed, skipped, blocked, unavailable or untrusted results are never reused.
    const freshness = latest?.status === "passed" ? resultFreshness(root, latest, defs.get(id), current, env) : { fresh: false };
    if (!all && freshness.fresh) reused.push({ id, status: "reused", freshBy: freshness.freshBy, runAt: latest.endedAt, logRef: latest.logRef });
    else run.push(id);
  }
  return { ids, run, reused, defs };
}

// A tracked run: the Stop hooks see it and let a session wait for it without claiming anything.
export function runLeasePath(root) {
  return join(paths(root).dir, "verification", "running.json");
}

export function activeRun(root) {
  const lease = readJsonQuiet(runLeasePath(root));
  if (!lease) return null;
  if (Date.parse(lease.expiresAt) < Date.now()) return null;
  if (lease.host === hostname() && !processAlive(lease.pid)) return null;
  return lease;
}

function withRunLease(root, ids, action) {
  const file = runLeasePath(root);
  const limits = limitsFor(root);
  const lease = { pid: process.pid, host: hostname(), ids, startedAt: now(), expiresAt: new Date(Date.now() + (ids.length * limits.checkTimeoutSeconds + 600) * 1000).toISOString() };
  try {
    writeJsonAtomic(file, lease);
  } catch {
    // Without the lease the Stop hooks simply do not know a run is in progress.
  }
  try {
    return action();
  } finally {
    if (readJsonQuiet(file)?.pid === process.pid) rmSync(file, { force: true });
  }
}

// ---------------------------------------------------------------------------------------------
// Affected checks and targeted-test hints for a diff (read-only; nothing is run)

function nearestManifest(root, file) {
  const parts = file.split("/");
  for (let depth = parts.length - 1; depth >= 0; depth -= 1) {
    const directory = parts.slice(0, depth).join("/");
    let names;
    try {
      names = readdirSync(join(root, directory || "."));
    } catch {
      continue;
    }
    const manifest = names.find((name) => /\.(?:csproj|fsproj|vbproj)$/.test(name)) ?? ["package.json", "pyproject.toml", "go.mod", "Cargo.toml", "pom.xml", "build.gradle", "build.gradle.kts", "composer.json", "pubspec.yaml"].find((name) => names.includes(name));
    if (manifest) return directory ? `${directory}/${manifest}` : manifest;
  }
  return null;
}

// Test projects that reference a changed project (one level of project references, read from the files).
function referencingTestProjects(root, projects) {
  const result = new Set();
  const wanted = new Set(projects.filter((path) => /\.(?:csproj|fsproj|vbproj)$/.test(path)).map((path) => path.split("/").at(-1).toLowerCase()));
  if (!wanted.size) return [];
  const listing = git(root, ["ls-files", "*.csproj", "*.fsproj", "*.vbproj"]);
  for (const project of (listing ?? "").split("\n").filter(Boolean)) {
    if (!/test/i.test(project)) continue;
    let text = "";
    try {
      text = readFileSync(join(root, project), "utf8");
    } catch {
      continue;
    }
    for (const match of text.matchAll(/ProjectReference\s+Include="([^"]+)"/g)) {
      if (wanted.has(match[1].replace(/\\/g, "/").split("/").at(-1).toLowerCase())) result.add(project);
    }
    if (wanted.has(project.split("/").at(-1).toLowerCase())) result.add(project);
  }
  return [...result].sort();
}

export function affectedChecks(stateRoot, { base = null, stage = "per-head" } = {}) {
  const root = codeRoot(stateRoot);
  const mergeBase = base ? git(root, ["merge-base", base, "HEAD"]) ?? base : null;
  const committed = mergeBase ? git(root, ["diff", "--name-only", "-z", mergeBase, "HEAD"]) : "";
  const working = git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]) ?? "";
  const changed = new Set((committed ?? "").split("\0").filter(Boolean));
  for (const entry of working.split("\0")) if (entry.length > 3) changed.add(entry.slice(3));
  const files = [...changed].map((file) => file.replace(/\\/g, "/")).filter((file) => !/^\.claude\/(?:deliveryiq|asterweave)\//.test(file)).sort();
  const contract = loadContract(stateRoot);
  const defs = checkDefinitions(stateRoot, loadRegistry(stateRoot), contract);
  const required = requiredCheckIds(stateRoot, contract, defs, { stage });
  const affected = [];
  const unaffected = [];
  for (const id of required) {
    const definition = defs.get(id);
    const globs = definition?.inputs;
    if (!globs?.length) affected.push({ id, why: "declares no inputs (any change affects it)" });
    else {
      const hits = files.filter((file) => matchesAny(globs, file) || matchesAny(ALWAYS_INPUTS, file));
      (hits.length ? affected : unaffected).push({ id, ...(hits.length ? { why: `inputs changed: ${hits.slice(0, 5).join(", ")}` } : {}) });
    }
  }
  const projects = [...new Set(files.map((file) => nearestManifest(root, file)).filter(Boolean))].sort();
  const packageJson = readText(root, "package.json") ?? "";
  const runner = /"vitest"/.test(packageJson) ? "vitest related <files>" : /"jest"/.test(packageJson) ? "jest --findRelatedTests <files>" : null;
  return {
    base: mergeBase,
    changedFiles: files,
    affected,
    unaffected,
    hints: {
      projects,
      testProjects: referencingTestProjects(root, projects),
      ...(runner ? { relatedTests: runner } : {}),
      note: "Run the targeted tests of these projects first; the broad suite runs once, in the final gate.",
    },
  };
}

// ---------------------------------------------------------------------------------------------
// CLI

function parseArgs(argv) {
  const positional = [];
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) positional.push(token);
    else if (argv[index + 1] === undefined || argv[index + 1].startsWith("--")) options[token.slice(2)] = true;
    else options[token.slice(2)] = argv[(index += 1)];
  }
  return { positional, options };
}

export function runCli(argv = process.argv.slice(2), cwd = process.cwd()) {
  const [command, ...rest] = argv;
  const { positional, options } = parseArgs(rest);
  const root = findRoot(cwd);
  const print = (value) => console.log(JSON.stringify(value, null, 2));
  switch (command) {
    case "discover": {
      const defs = checkDefinitions(root);
      print({ root, checks: [...defs.values()].map(({ id, kind, command: line, source, required }) => ({ id, kind, command: line, source, required })) });
      return 0;
    }
    case "register":
      print(registerCheck(root, { id: options.id, command: options.command, kind: options.kind, timeoutSeconds: options.timeout, inputs: options.inputs }));
      return 0;
    case "run": {
      const phase = typeof options.phase === "string" ? options.phase : "verify";
      if (!["verify", "before-fix", "baseline"].includes(phase)) throw new Error("--phase must be verify, before-fix or baseline.");
      let ids = positional;
      let reused = [];
      let defs;
      if (options.required) {
        if (phase !== "verify") throw new Error("--required runs the verification set; name the check for a before-fix or baseline run.");
        // Only what is not already proven runs: a passing result that still matches the code is reused.
        const planned = planRequiredRun(root, { stage: options.final ? "final" : "per-head", all: Boolean(options.all) });
        if (!planned.ids.length) throw new Error("No required checks are defined; nothing was run and nothing is verified.");
        ({ run: ids, reused, defs } = planned);
      } else if (!ids.length) {
        throw new Error("Name a check id or pass --required.");
      }
      defs ??= checkDefinitions(root);
      const runs = ids.length ? withRunLease(root, ids, () => ids.map((id) => executeCheck(root, id, { phase, defs }))) : [];
      if (reused.length) {
        try {
          appendEvent(root, { type: "check.reused", checks: reused.map((item) => item.id) });
        } catch {
          // telemetry only
        }
      }
      print([...reused, ...runs.map(({ id, status, exitCode, durationMs, summary, reason, logRef, signature }) => ({ id, status, exitCode, durationMs, summary, reason, logRef, signature }))]);
      // before-fix runs are expected to fail; every other run must pass.
      return runs.every((run) => (phase === "before-fix" ? run.status === "failed" : run.status === "passed")) ? 0 : 1;
    }
    case "skip":
      print(skipCheck(root, positional[0], options.reason));
      return 0;
    case "affected":
      print(affectedChecks(root, { base: typeof options.base === "string" ? options.base : null, stage: options.final ? "final" : "per-head" }));
      return 0;
    case "status":
    case "gate": {
      const stage = typeof options.stage === "string" ? options.stage : "final";
      const gate = evaluateGate(root, { stage });
      print({ ...gate, ...(activeRun(root) ? { running: activeRun(root) } : {}) });
      if (gate.verdict === "error") return 2;
      return gate.completionAllowed ? 0 : 1;
    }
    default:
      console.error(`Usage:
  verification-registry.mjs discover
  verification-registry.mjs register --id <kebab> --command <cmd> [--kind <k>] [--timeout <s>] [--inputs <glob,glob>]
  verification-registry.mjs run <id>... [--phase verify|before-fix|baseline]
  verification-registry.mjs run --required [--final] [--all]   (runs only missing, stale or failing required checks; --all forces every one)
  verification-registry.mjs affected [--base <ref>] [--final]
  verification-registry.mjs skip <id> --reason <t>
  verification-registry.mjs status | gate [--stage per-head|final]     (exit 0 pass, 1 not verified, 2 gate error)`);
      return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = runCli();
  } catch (error) {
    console.error(`DeliveryIQ verification error: ${error.message}`);
    process.exitCode = 2;
  }
}
