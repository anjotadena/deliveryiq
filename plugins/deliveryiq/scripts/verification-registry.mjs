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
import { codeRoot, findRoot, limitsFor, loadConfig, loadContract, now, paths, readJson, sha, writeJsonAtomic } from "./lib/task-store.mjs";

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
  const clean = git(root, ["status", "--porcelain", "--untracked-files=all", "--", ".", ...exclude]) === "";
  const indexPath = git(root, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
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
  return { git: true, head, branch, clean, fingerprint: `tree:${tree}`, tree };
}

// Dependencies and configuration that change what a check means, whatever inputs a check declares.
const ALWAYS_INPUTS = ["**/package.json", "**/*lock*", "**/*.csproj", "**/*.fsproj", "**/Directory.*.props", "**/pyproject.toml", "**/requirements*.txt", "**/go.mod", "**/go.sum", "**/Cargo.toml", "**/pom.xml", "**/build.gradle*", "**/composer.json", ".claude/deliveryiq.json", ".claude/asterweave.json"];

// A check that declares `inputs` is fresh as long as those files, the dependency manifests and its own
// command are unchanged, so an unrelated edit (documentation, another module) does not force a rerun. Anything
// undeclared falls back to the whole-tree fingerprint, which is always safe.
export function scopedFingerprint(root, current, definition) {
  const globs = definition?.inputs;
  if (!current?.git || !current.tree || !Array.isArray(globs) || globs.length === 0) return null;
  const listing = git(root, ["ls-tree", "-r", current.tree]);
  if (listing === null) return null;
  const selected = [];
  for (const line of listing.split("\n")) {
    const match = line.match(/^\d+ \w+ ([0-9a-f]+)\t(.+)$/);
    if (match && (matchesAny(globs, match[2]) || matchesAny(ALWAYS_INPUTS, match[2]))) selected.push(match[2] + "\0" + match[1]);
  }
  return { inputs: [...globs].sort(), fingerprint: "scoped:" + sha([definition.command, ...selected.sort()].join("\n")) };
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
    required: true,
  }));
}

export function loadRegistry(root) {
  const registry = readJson(paths(root).registry, null) ?? {};
  return { schemaVersion: 1, checks: {}, results: {}, regressions: {}, baselines: {}, preexisting: {}, ...registry };
}

function saveRegistry(root, registry) {
  writeJsonAtomic(paths(root).registry, registry);
}

// Adapter gates win, then manually registered checks, then discovered ones.
export function checkDefinitions(root, registry = loadRegistry(root)) {
  const defs = new Map();
  for (const check of discoverChecks(root)) defs.set(check.id, check);
  for (const check of Object.values(registry.checks)) defs.set(check.id, { ...check, required: false });
  for (const check of adapterGates(root)) defs.set(check.id, check);
  return defs;
}

export function requiredCheckIds(root, contract, defs = checkDefinitions(root)) {
  const ids = new Set([...defs.values()].filter((check) => check.required).map((check) => check.id));
  for (const id of contract?.requiredChecks ?? []) ids.add(id);
  for (const criterion of contract?.criteria ?? []) for (const id of criterion.checks ?? []) ids.add(id);
  if (contract?.bugfix?.regressionCheck) ids.add(contract.bugfix.regressionCheck);
  return [...ids];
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

export function runCheck(root, id, { phase = "verify", env = process.env, defs = checkDefinitions(root) } = {}) {
  const definition = defs.get(id);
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
    revision: { head: revision.head, branch: revision.branch, clean: revision.clean, fingerprint: revision.fingerprint },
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
  const timeoutMs = (definition.timeoutSeconds ?? limits.checkTimeoutSeconds) * 1000;
  const spawned = spawnSync(viaShell ? `"${executable}" ${tokens.slice(1).join(" ")}` : executable, viaShell ? [] : tokens.slice(1), {
    cwd: codeRoot(root),
    encoding: "utf8",
    shell: viaShell,
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    env: { CI: "true", ...env, NoDefaultCurrentDirectoryInExePath: "1" },
  });
  if (spawned.error && spawned.error.code === "ENOENT") return finish("unavailable", { reason: `could not start "${tokens[0]}" (${spawned.error.code})` });
  const output = `${spawned.stdout ?? ""}${spawned.stderr ?? ""}`;
  const redacted = redactText(output.length > LOG_LIMIT ? output.slice(-LOG_LIMIT) : output).text;
  const logDirectory = paths(root).logs;
  mkdirSync(logDirectory, { recursive: true });
  const logName = `${slug(id)}-${phase}-${startedAt.replace(/[:.]/g, "-")}.log`;
  writeFileSync(join(logDirectory, logName), `$ ${base.command}\n# exit ${spawned.status ?? spawned.signal}\n${redacted}`, { mode: 0o600 });
  const timedOut = spawned.error?.code === "ETIMEDOUT";
  const status = !timedOut && spawned.status === 0 ? "passed" : "failed";
  const tail = redacted.split(/\r?\n/).filter((line) => line.trim()).slice(-4).join(" | ").slice(0, 400);
  // A check may write into the tree (reports, caches, lockfiles). Bind the result to the tree as the run left
  // it, and say so, so such a check can be fresh afterwards; an edit made later still invalidates it.
  const after = codeFingerprint(root);
  return finish(status, {
    revision: { ...base.revision, fingerprint: after.fingerprint, modifiedTree: after.fingerprint !== revision.fingerprint, ...scopedRevision(root, after, definition) },
    exitCode: spawned.status,
    summary: timedOut ? `timed out after ${limits.checkTimeoutSeconds}s${tail ? `: ${tail}` : ""}` : tail,
    reason: timedOut ? "timeout" : null,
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

export function registerCheck(root, { id, command, kind, timeoutSeconds }) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id ?? "")) throw new Error("--id must be kebab-case.");
  if (discoverChecks(root).some((check) => check.id === id) || adapterGates(root).some((check) => check.id === id)) {
    throw new Error(`Refusing to register ${id}: it would shadow a check discovered from the project or defined by the adapter.`);
  }
  const problem = sandboxCheck(command);
  if (problem) throw new Error(`Refusing to register ${id}: ${problem}.`);
  const registry = loadRegistry(root);
  registry.checks[id] = { id, command: command.trim(), kind: kind || inferKind(id), source: "registered", tool: command.trim().split(/\s+/)[0], timeoutSeconds: timeoutSeconds ? Number(timeoutSeconds) : undefined };
  saveRegistry(root, registry);
  return registry.checks[id];
}

// ---------------------------------------------------------------------------------------------
// The gate

export function evaluateGate(root, { env = process.env } = {}) {
  try {
    return evaluate(root, env);
  } catch (error) {
    // The gate must fail visibly when it cannot do its job; it never reports success from a failure.
    return { verdict: "error", completionAllowed: false, error: error.message, reasons: [`verification gate error: ${error.message}`], checks: [], criteria: [], preexisting: [], signature: "gate-error" };
  }
}

function evaluate(root, env) {
  const contract = loadContract(root);
  const registry = loadRegistry(root);
  const defs = checkDefinitions(root, registry);
  const required = requiredCheckIds(root, contract, defs);
  const current = codeFingerprint(root);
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
      entry.fresh = latest.revision?.fingerprint === current.fingerprint;
      // Scoped freshness: the same declared inputs, unchanged, keep a result valid across unrelated edits.
      if (!entry.fresh && latest.revision?.scoped) {
        const scoped = scopedFingerprint(root, current, defs.get(id));
        if (scoped && scoped.fingerprint === latest.revision.scoped && JSON.stringify(scoped.inputs) === JSON.stringify(latest.revision.scopedInputs)) {
          entry.fresh = true;
          entry.freshBy = "declared-inputs";
        }
      }
      entry.reason = latest.reason ?? (latest.status === "failed" ? latest.summary : null);
      if (!entry.fresh) {
        entry.reason = "code changed since this result";
        reasons.push(`${id}: stale — the code changed after the last ${latest.status} run; re-run it`);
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
    signature: sha(`${verdict}|${bad}|${reasons.length}`).slice(0, 12),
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
      print(registerCheck(root, { id: options.id, command: options.command, kind: options.kind, timeoutSeconds: options.timeout }));
      return 0;
    case "run": {
      const defs = checkDefinitions(root);
      const phase = typeof options.phase === "string" ? options.phase : "verify";
      if (!["verify", "before-fix", "baseline"].includes(phase)) throw new Error("--phase must be verify, before-fix or baseline.");
      const ids = options.required ? requiredCheckIds(root, loadContract(root), defs) : positional;
      if (!ids.length) throw new Error(options.required ? "No required checks are defined; nothing was run and nothing is verified." : "Name a check id or pass --required.");
      const runs = ids.map((id) => executeCheck(root, id, { phase, defs }));
      print(runs.map(({ id, status, exitCode, durationMs, summary, reason, logRef, signature }) => ({ id, status, exitCode, durationMs, summary, reason, logRef, signature })));
      // before-fix runs are expected to fail; every other run must pass.
      return runs.every((run) => (phase === "before-fix" ? run.status === "failed" : run.status === "passed")) ? 0 : 1;
    }
    case "skip":
      print(skipCheck(root, positional[0], options.reason));
      return 0;
    case "status":
    case "gate": {
      const gate = evaluateGate(root);
      print(gate);
      if (gate.verdict === "error") return 2;
      return gate.completionAllowed ? 0 : 1;
    }
    default:
      console.error(`Usage:
  verification-registry.mjs discover
  verification-registry.mjs register --id <kebab> --command <cmd> [--kind <k>] [--timeout <s>]
  verification-registry.mjs run <id>... | --required [--phase verify|before-fix|baseline]
  verification-registry.mjs skip <id> --reason <t>
  verification-registry.mjs status | gate     (exit 0 pass, 1 not verified, 2 gate error)`);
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
