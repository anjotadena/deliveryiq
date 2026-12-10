// Shared storage for the task contract, its event log, and bounded-loop limits.
// Everything lives under .claude/deliveryiq/ (gitignored workflow state). Zero dependencies, Node 18+.

import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { redactDeep } from "../handoff-state.mjs";
import { stateDir, adapterFile, envVar } from "./paths.mjs";
import { canonical, readMarker } from "./workspace-marker.mjs";

export const sha = (value) => createHash("sha256").update(String(value)).digest("hex");
export const now = () => new Date().toISOString();

export const DEFAULT_LIMITS = Object.freeze({
  maxRepairAttempts: 3, // Stop-gate blocks per task before it checkpoints and lets the turn end
  maxNoProgress: 2, // consecutive blocks with an unchanged code fingerprint
  maxRepeatedFailures: 3, // consecutive blocks with the same failing-check signature
  checkTimeoutSeconds: 600,
  gateOnStop: true,
  maxFiles: 40, // unique files read during exploration
  maxSearches: 60, // grep/glob calls during exploration
  identicalAttemptLimit: 3, // identical failed attempts before a fresh context is recommended
  correctionLimit: 3, // user corrections before a fresh context is recommended
  driftLimit: 3, // distinct out-of-scope edits before a fresh context is recommended
  retainDays: 30,
  keepCheckpoints: 5,
  planApproval: "auto", // "auto" | "human"
});

export function paths(root) {
  const dir = stateDir(root);
  return {
    dir,
    contract: join(dir, "contract.json"),
    events: join(dir, "task-events.jsonl"),
    checkpoint: join(dir, "checkpoint.json"),
    checkpoints: join(dir, "checkpoints"),
    archive: join(dir, "contracts"),
    registry: join(dir, "verification", "registry.json"),
    logs: join(dir, "verification", "logs"),
    lock: join(dir, ".contract.lock"),
  };
}

// The repository root is the nearest ancestor holding a DeliveryIQ contract, else a Git root, else `cwd`.
// Inside a batch worktree it is the checkout that owns the delivery: task state never lives in a worktree,
// so removing one loses no state.
export function findRoot(cwd = process.cwd()) {
  let directory = resolve(cwd);
  for (;;) {
    if (existsSync(join(stateDir(directory), "contract.json"))) return directory;
    // Never reach above the repository: a contract in a parent directory belongs to something else.
    if (existsSync(join(directory, ".git"))) {
      const marker = readMarker(directory);
      return marker && existsSync(marker.stateRoot) ? marker.stateRoot : directory;
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return resolve(cwd);
}

export function readJson(file, fallback = null) {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    // A damaged file must never read as "no file": callers decide whether that is fatal.
    const failure = new Error(`${file} is not valid JSON (${error.message})`);
    failure.code = "DELIVERYIQ_CORRUPT_STATE";
    throw failure;
  }
}

export function writeJsonAtomic(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  try {
    renameSync(temporary, file);
  } catch (error) {
    if (!existsSync(file)) throw error;
    unlinkSync(file);
    renameSync(temporary, file);
  }
}

export function appendEvent(root, event) {
  const target = paths(root).events;
  mkdirSync(dirname(target), { recursive: true });
  appendFileSync(target, `${JSON.stringify(redactDeep({ at: now(), ...event }).value)}\n`, { mode: 0o600 });
}

// Hooks run concurrently, so read-modify-write cycles take a short directory lock.
export function withLock(root, action, { timeoutMs = 3000, staleMs = 10_000 } = {}) {
  const { lock, dir } = paths(root);
  mkdirSync(dir, { recursive: true });
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > staleMs) rmSync(lock, { recursive: true, force: true });
      } catch {
        // The holder released it between the two calls; retry.
      }
      if (Date.now() > deadline) throw new Error("Timed out waiting for the DeliveryIQ contract lock.");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  try {
    return action();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

export const CONTRACT_ID = /^tc-[0-9a-f]{8}$/;

// State files can be committed by anyone who controls the repository, so their shape is checked before
// any field is used in a path, a git argument or a prompt.
export function loadContract(root) {
  const contract = readJson(paths(root).contract, null);
  if (contract === null) return null;
  if (typeof contract !== "object" || Array.isArray(contract) || !CONTRACT_ID.test(String(contract.contractId))) {
    const failure = new Error(`${paths(root).contract} is not a valid DeliveryIQ contract (bad contractId); refusing to use it`);
    failure.code = "DELIVERYIQ_CORRUPT_STATE";
    throw failure;
  }
  return contract;
}

// Where the code of the active task is: the batch worktree its contract names, else the root itself. The
// path counts only while that worktree's own marker points back here, so an edited state file cannot aim
// checks at another directory.
// Where the caller stands makes no difference: the gate always judges the integrated batch, never one agent's part.
export function codeRoot(root) {
  let workspace = null;
  try {
    const contract = loadContract(root);
    if (["active", "blocked"].includes(contract?.status)) workspace = contract.workspace; // a finished task's worktree may be gone
  } catch {
    return root; // a damaged contract is reported by its own readers
  }
  if (!workspace) return root;
  const marker = readMarker(workspace);
  if (!marker || canonical(marker.stateRoot) !== canonical(root)) throw new Error(`The task's workspace ${workspace} is missing or is not owned by this delivery; run batch-state.mjs start again to restore it.`);
  return workspace;
}

export function requireContract(root) {
  const contract = loadContract(root);
  if (!contract) throw new Error("No task contract. Run task-contract.mjs init first.");
  return contract;
}

// Redacts secret-shaped text before anything is persisted, then writes atomically.
export function saveContract(root, contract, event = null) {
  contract.updatedAt = now();
  const { value } = redactDeep(contract);
  if (contract.workspace) value.workspace = contract.workspace; // a path: redacting part of it would break it
  writeJsonAtomic(paths(root).contract, value);
  if (event) appendEvent(root, { contractId: value.contractId, ...event });
  return value;
}

export function updateContract(root, mutate, event = null) {
  return withLock(root, () => {
    const contract = requireContract(root);
    const result = mutate(contract);
    const saved = saveContract(root, contract, typeof event === "function" ? event(contract, result) : event);
    return { contract: saved, result };
  });
}

export function loadConfig(root) {
  try {
    const value = readJson(adapterFile(root), {});
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

const integer = (value, min, max, fallback) => (Number.isInteger(value) && value >= min && value <= max ? value : fallback);

// Defaults, then repository configuration, then the process environment. Invalid values fall back silently.
export function limitsFor(root, env = process.env) {
  const config = loadConfig(root);
  const verification = config.verification ?? {};
  const exploration = config.exploration ?? {};
  const loops = config.loops ?? {};
  const checkpoint = config.checkpoint ?? {};
  const D = DEFAULT_LIMITS;
  const limits = {
    maxRepairAttempts: integer(verification.maxRepairAttempts, 1, 10, D.maxRepairAttempts),
    maxNoProgress: integer(verification.maxNoProgress, 1, 5, D.maxNoProgress),
    maxRepeatedFailures: integer(verification.maxRepeatedFailures, 1, 10, D.maxRepeatedFailures),
    checkTimeoutSeconds: integer(verification.checkTimeoutSeconds, 1, 7200, D.checkTimeoutSeconds),
    gateOnStop: verification.gateOnStop === false ? false : D.gateOnStop,
    maxFiles: integer(exploration.maxFiles, 5, 500, D.maxFiles),
    maxSearches: integer(exploration.maxSearches, 5, 500, D.maxSearches),
    identicalAttemptLimit: integer(loops.identicalAttemptLimit, 2, 10, D.identicalAttemptLimit),
    correctionLimit: integer(loops.correctionLimit, 2, 10, D.correctionLimit),
    driftLimit: integer(loops.driftLimit, 2, 20, D.driftLimit),
    retainDays: integer(checkpoint.retainDays, 1, 365, D.retainDays),
    keepCheckpoints: integer(checkpoint.keep, 1, 50, D.keepCheckpoints),
    planApproval: config.autonomy?.planApproval === "human" ? "human" : D.planApproval,
  };
  if (envVar("NO_VERIFY_GATE", env) === "1") limits.gateOnStop = false;
  return limits;
}

export const newId = (prefix) => `${prefix}-${randomUUID().slice(0, 8)}`;
