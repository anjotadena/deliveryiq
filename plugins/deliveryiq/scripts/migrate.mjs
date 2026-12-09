#!/usr/bin/env node
// Migrate a repository from the Asterweave-era layout to DeliveryIQ. Reviewable, idempotent, reversible.
//
//   migrate.mjs plan     [--root .]                       what would change (writes nothing)
//   migrate.mjs apply    [--root .] [--include-active]    perform it, recording an undo log
//   migrate.mjs rollback [--root .] [--force]             undo the last migration
//   migrate.mjs status   [--root .]                       legacy artifacts still present
//
// What moves: `.claude/asterweave/` (workflow state), `.claude/asterweave.json` (adapter) and
// `.claude/asterweave-scaffold.json` (managed-artifact manifest). What is rewritten: legacy
// `asterweave:` agent/skill namespaces and `.claude/asterweave*` paths, ONLY inside artifacts the
// manifest proves DeliveryIQ generated and nobody edited since. What is only reported: everything
// the user owns (edited artifacts, CLAUDE.md, settings, CI workflows, package scripts).
// An unfinished delivery blocks the state move unless --include-active is given.
// Everything is a byte-exact rename or an exact-string replace, so CRLF files stay CRLF.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const sha = (text) => createHash("sha256").update(text).digest("hex");
const REWRITES = [
  [".claude/asterweave-scaffold.json", ".claude/deliveryiq-scaffold.json"],
  [".claude/asterweave.json", ".claude/deliveryiq.json"],
  [".claude/asterweave/", ".claude/deliveryiq/"],
  ["asterweave-skill", "deliveryiq-skill"],
  ["asterweave:", "deliveryiq:"],
];
const MANUAL_SCAN = [".github/workflows", "CLAUDE.md", ".claude/settings.json", ".claude/settings.local.json", "package.json", "Makefile", ".mcp.json"];
const RECORD = (root) => join(root, ".claude", "deliveryiq", "migration", "record.json");

const posix = (value) => value.split(sep).join("/");
const read = (file) => readFileSync(file, "utf8");

function unfinished(root) {
  const reasons = [];
  for (const [file, label] of [[".claude/asterweave/state.json", "delivery graph"], [".claude/asterweave/contract.json", "task contract"]]) {
    const path = join(root, file);
    if (!existsSync(path)) continue;
    try {
      const value = JSON.parse(read(path));
      const status = value.status ?? value.outcome ?? "active";
      if (!["delivered", "abandoned", "complete", "completed", "passed", "failed", "cancelled"].includes(String(status))) reasons.push(`${label} is ${status}`);
    } catch {
      reasons.push(`${label} could not be read; treating as active`);
    }
  }
  if (existsSync(join(root, ".claude", "asterweave", "completion"))) {
    try {
      if (readdirSync(join(root, ".claude", "asterweave", "completion")).length) reasons.push("a project-completion run directory exists");
    } catch { /* unreadable: ignore */ }
  }
  return reasons;
}

function manifestOf(root, name) {
  const file = join(root, ".claude", name);
  if (!existsSync(file)) return null;
  try {
    return { file, json: JSON.parse(read(file)) };
  } catch {
    return null;
  }
}

function rewriteText(text) {
  let out = text;
  const applied = [];
  for (const [from, to] of REWRITES) {
    if (out.includes(from)) {
      out = out.split(from).join(to);
      applied.push(from);
    }
  }
  return { out, applied };
}

export function plan(rootInput) {
  const root = resolve(rootInput);
  const operations = [];
  const manual = [];
  const blocked = [];
  const claude = join(root, ".claude");
  const exists = (name) => existsSync(join(claude, name));

  const moves = [["asterweave", "deliveryiq", "workflow state"], ["asterweave.json", "deliveryiq.json", "repository adapter"], ["asterweave-scaffold.json", "deliveryiq-scaffold.json", "managed-artifact manifest"]];
  for (const [from, to, label] of moves) {
    if (!exists(from)) continue;
    if (exists(to)) {
      blocked.push(`${label}: both .claude/${from} and .claude/${to} exist; merge by hand, then remove the legacy one`);
      continue;
    }
    operations.push({ type: "move", from: `.claude/${from}`, to: `.claude/${to}`, label });
  }
  const active = unfinished(root);
  const stateMove = operations.find((operation) => operation.from === ".claude/asterweave");
  if (stateMove && active.length) stateMove.requiresIncludeActive = active;

  // Rewrites inside DeliveryIQ-generated, unedited artifacts only.
  const manifest = manifestOf(root, "asterweave-scaffold.json") ?? manifestOf(root, "deliveryiq-scaffold.json");
  const managedPaths = new Set();
  for (const artifact of manifest?.json.artifacts ?? []) {
    const file = join(root, artifact.path);
    if (!existsSync(file)) continue;
    const text = read(file);
    const { out, applied } = rewriteText(text);
    if (!applied.length) continue;
    if (sha(text) !== artifact.sha256) {
      manual.push({ path: artifact.path, why: `edited since DeliveryIQ generated it and still mentions ${applied.join(", ")}; update it yourself` });
      continue;
    }
    managedPaths.add(artifact.path);
    operations.push({ type: "rewrite", path: artifact.path, replacements: applied, beforeSha: sha(text), afterSha: sha(out), manifestArtifact: true });
  }

  // .gitignore: keep the new state directory out of Git (append only).
  const ignore = join(root, ".gitignore");
  if (existsSync(ignore) && read(ignore).includes(".claude/asterweave/") && !read(ignore).includes(".claude/deliveryiq/")) {
    operations.push({ type: "append", path: ".gitignore", text: ".claude/deliveryiq/\n", beforeSha: sha(read(ignore)) });
  }

  // Report-only: user-owned files that still use the old name.
  const scan = (file) => {
    const relPath = posix(relative(root, file));
    if (managedPaths.has(relPath)) return;
    let text;
    try {
      if (statSync(file).size > 512_000) return;
      text = read(file);
    } catch {
      return;
    }
    const hit = REWRITES.map(([from]) => from).concat(["asterweave@"]).filter((needle) => text.includes(needle));
    if (hit.length) manual.push({ path: relPath, why: `mentions ${[...new Set(hit)].join(", ")}` });
  };
  for (const entry of MANUAL_SCAN) {
    const path = join(root, entry);
    if (!existsSync(path)) continue;
    if (statSync(path).isDirectory()) for (const child of readdirSync(path)) scan(join(path, child));
    else scan(path);
  }
  // Settings key for the plugin itself: the marketplace `renames` entry rewrites it for marketplace installs.
  return { root, operations, manual, blocked, active, nothingToDo: operations.length === 0 && blocked.length === 0 };
}

function backupPath(root, id, path) {
  return join(root, ".claude", "deliveryiq", "migration", id, "backup", path);
}

export function apply(rootInput, { includeActive = false } = {}) {
  const root = resolve(rootInput);
  const proposed = plan(root);
  if (proposed.blocked.length) throw new Error(`Cannot migrate until resolved:\n- ${proposed.blocked.join("\n- ")}`);
  const guarded = proposed.operations.find((operation) => operation.requiresIncludeActive);
  if (guarded && !includeActive) throw new Error(`An unfinished delivery uses the legacy state (${guarded.requiresIncludeActive.join("; ")}). Finish or pause it, or rerun with --include-active (the state is moved byte-for-byte; scripts keep finding it).`);
  if (proposed.nothingToDo) return { applied: [], manual: proposed.manual, alreadyMigrated: true };

  const id = new Date().toISOString().replace(/[:.]/g, "-");
  const done = [];
  const backups = [];
  const undo = (error) => {
    for (const operation of [...done].reverse()) {
      try {
        if (operation.type === "move") renameSync(join(root, operation.to), join(root, operation.from));
        else if (operation.type === "rewrite") writeFileSync(join(root, operation.path), backups.find((b) => b.path === operation.path).text);
        else writeFileSync(join(root, operation.path), operation.beforeText);
      } catch { /* best effort: report the original failure */ }
    }
    throw error;
  };

  // Rewrites first (while the manifest is still in its legacy place), then moves, then the append.
  const ordered = [...proposed.operations.filter((o) => o.type === "rewrite"), ...proposed.operations.filter((o) => o.type === "move"), ...proposed.operations.filter((o) => o.type === "append")];
  for (const operation of ordered) {
    try {
      if (operation.type === "rewrite") {
        const file = join(root, operation.path);
        const text = read(file);
        if (sha(text) !== operation.beforeSha) throw new Error(`${operation.path} changed while migrating; rerun`);
        backups.push({ path: operation.path, text });
        writeFileSync(file, rewriteText(text).out);
        done.push(operation);
      } else if (operation.type === "move") {
        renameSync(join(root, operation.from), join(root, operation.to));
        done.push(operation);
      } else {
        const file = join(root, operation.path);
        const text = read(file);
        if (sha(text) !== operation.beforeSha) throw new Error(`${operation.path} changed while migrating; rerun`);
        writeFileSync(file, `${text}${text.endsWith("\n") || text === "" ? "" : "\n"}${operation.text}`);
        done.push({ ...operation, beforeText: text });
      }
    } catch (error) {
      undo(error);
    }
  }

  // The manifest keeps its meaning only if its hashes follow the rewritten artifacts.
  const manifest = manifestOf(root, "deliveryiq-scaffold.json");
  if (manifest) {
    let changed = false;
    for (const artifact of manifest.json.artifacts ?? []) {
      const operation = proposed.operations.find((o) => o.type === "rewrite" && o.path === artifact.path);
      if (operation && artifact.sha256 === operation.beforeSha) {
        artifact.sha256 = operation.afterSha;
        changed = true;
      }
    }
    if (changed) {
      const original = read(manifest.file);
      backups.push({ path: ".claude/deliveryiq-scaffold.json", text: original });
      const crlf = original.includes("\r\n");
      const body = `${JSON.stringify(manifest.json, null, 2)}\n`;
      writeFileSync(manifest.file, crlf ? body.replace(/\n/g, "\r\n") : body);
    }
  }

  for (const backup of backups) {
    const target = backupPath(root, id, backup.path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, backup.text);
  }
  const record = { version: 1, id, at: new Date().toISOString(), operations: done.map(({ requiresIncludeActive, ...rest }) => rest), manifestRewritten: backups.some((b) => b.path === ".claude/deliveryiq-scaffold.json") };
  mkdirSync(dirname(RECORD(root)), { recursive: true });
  writeFileSync(RECORD(root), `${JSON.stringify(record, null, 2)}\n`);
  return { applied: record.operations.map((o) => ({ type: o.type, path: o.path ?? `${o.from} -> ${o.to}` })), manual: proposed.manual, recordId: id, rollback: "node scripts/migrate.mjs rollback" };
}

export function rollback(rootInput, { force = false } = {}) {
  const root = resolve(rootInput);
  const recordFile = RECORD(root);
  if (!existsSync(recordFile)) throw new Error("No migration record found; nothing to roll back.");
  const record = JSON.parse(read(recordFile));

  // Check everything first: a refused rollback must leave the repository exactly as it found it.
  const problems = [];
  for (const operation of record.operations) {
    if (operation.type === "append") {
      const separator = operation.beforeText.endsWith("\n") || operation.beforeText === "" ? "" : "\n";
      const expected = operation.beforeText + separator + operation.text;
      if (read(join(root, operation.path)) !== expected) problems.push(`${operation.path} changed after migration; use --force to restore the original`);
    } else if (operation.type === "rewrite" && sha(read(join(root, operation.path))) !== operation.afterSha) {
      problems.push(`${operation.path} was edited after migration; use --force to overwrite it with the original`);
    }
  }
  if (problems.length && !force) throw new Error(["Rollback refused, nothing was changed:", ...problems.map((problem) => `- ${problem}`)].join("\n"));

  // Park the record and backups outside the directory that moves back.
  const staged = join(root, ".claude", `.deliveryiq-migration-${record.id}`);
  renameSync(join(root, ".claude", "deliveryiq", "migration"), staged);
  const backup = (path) => read(join(staged, record.id, "backup", path));
  for (const operation of [...record.operations].reverse()) {
    if (operation.type === "append") writeFileSync(join(root, operation.path), operation.beforeText);
    else if (operation.type === "move") renameSync(join(root, operation.to), join(root, operation.from));
    else if (operation.type === "rewrite") writeFileSync(join(root, operation.path), backup(operation.path));
  }
  if (record.manifestRewritten) {
    const legacy = join(root, ".claude", "asterweave-scaffold.json");
    writeFileSync(existsSync(legacy) ? legacy : join(root, ".claude", "deliveryiq-scaffold.json"), backup(".claude/deliveryiq-scaffold.json"));
  }
  rmSync(staged, { recursive: true, force: true });
  return { rolledBack: record.id, restored: record.operations.map((operation) => operation.path ?? operation.from) };
}

export function status(rootInput) {
  const root = resolve(rootInput);
  const legacy = [".claude/asterweave", ".claude/asterweave.json", ".claude/asterweave-scaffold.json"].filter((path) => existsSync(join(root, path)));
  return { legacyPresent: legacy, migrated: existsSync(RECORD(root)), unfinishedDelivery: unfinished(root) };
}

export function runCli(argv = process.argv.slice(2), out = (text) => console.log(text)) {
  const flags = new Set(argv.filter((arg) => arg.startsWith("--")));
  const rootIndex = argv.indexOf("--root");
  const root = resolve(rootIndex >= 0 ? argv[rootIndex + 1] : process.cwd());
  const command = argv.find((arg) => !arg.startsWith("--") && arg !== argv[rootIndex + 1]) ?? "plan";
  const print = (value) => out(JSON.stringify(value, null, 2));
  switch (command) {
    case "plan":
      print(plan(root));
      return 0;
    case "apply":
      print(apply(root, { includeActive: flags.has("--include-active") }));
      return 0;
    case "rollback":
      print(rollback(root, { force: flags.has("--force") }));
      return 0;
    case "status":
      print(status(root));
      return 0;
    default:
      out("Commands: plan, apply [--include-active], rollback [--force], status.");
      return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = runCli();
  } catch (error) {
    console.error(`DeliveryIQ migrate error: ${error.message}`);
    process.exitCode = 2;
  }
}
