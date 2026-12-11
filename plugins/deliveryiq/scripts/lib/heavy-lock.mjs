// Machine-wide heavy-job coordination: builds, test suites, migration checks and final gates take one of a
// small number of slots, so parallel sessions, batches and worktrees on the same machine do not run out of
// memory together. Zero dependencies, Node 18+, cross-platform.
//
// - Atomic: a slot is a directory created with mkdir, which either succeeds or fails as a whole.
// - Identity: the holder records host, PID, its start time when the OS exposes it, and an expiry. A slot whose
//   holder is gone, was replaced by another process with the same PID, or outlived its expiry is reclaimed.
// - Bounded: waiting ends after `waitSeconds`; the caller reports "busy", it never spins forever.
// - Re-entrant: a process started under a held slot inherits DELIVERYIQ_HEAVY_LOCK_TOKEN and does not take a
//   second one, so a gate that calls another gate cannot deadlock on itself.
// - Never kills anything: unrelated processes and containers are only reported, never stopped.

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { freemem, hostname, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

import { envVar } from "./paths.mjs";

export const TOKEN_VARIABLE = "DELIVERYIQ_HEAVY_LOCK_TOKEN";
export const DEFAULTS = Object.freeze({ enabled: true, maxConcurrent: null, memoryPerJobGb: 6, waitSeconds: 1800, leaseSeconds: 7800 });

const GB = 1024 ** 3;
const integer = (value, min, max) => (Number.isInteger(value) && value >= min && value <= max ? value : null);

/** Machine-wide by default (shared by every checkout and worktree); a user may move it with an env variable. */
export function lockDirectory(env = process.env) {
  return envVar("HEAVY_LOCK_DIR", env) || join(tmpdir(), "deliveryiq-heavy-jobs");
}

/** Settings from the adapter's `heavyJobs` section, bounded. A repository may lower concurrency, never disable safety. */
export function heavySettings(config = {}, env = process.env) {
  const section = config?.heavyJobs && typeof config.heavyJobs === "object" ? config.heavyJobs : {};
  const settings = {
    enabled: section.enabled === false ? false : DEFAULTS.enabled,
    maxConcurrent: integer(section.maxConcurrent, 1, 8),
    memoryPerJobGb: integer(section.memoryPerJobGb, 1, 64) ?? DEFAULTS.memoryPerJobGb,
    waitSeconds: integer(section.waitSeconds, 10, 14_400) ?? DEFAULTS.waitSeconds,
    leaseSeconds: DEFAULTS.leaseSeconds,
  };
  if (envVar("NO_HEAVY_LOCK", env) === "1") settings.enabled = false;
  return settings;
}

/** Slots the machine can afford: the configured number, else total memory divided by the per-job need (1–4). */
export function slotCount(settings, memory = { total: totalmem(), free: freemem() }) {
  if (settings.maxConcurrent) return settings.maxConcurrent;
  return Math.max(1, Math.min(4, Math.floor(memory.total / (settings.memoryPerJobGb * GB) / 2)));
}

// Linux exposes a process start time; elsewhere PID liveness plus the lease expiry is the identity check.
export function processStartTime(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? null;
  } catch {
    return null;
  }
}

export function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM"; // exists, owned by another user
  }
}

function readHolder(slot) {
  try {
    return JSON.parse(readFileSync(join(slot, "holder.json"), "utf8"));
  } catch {
    return null;
  }
}

/** Why a held slot may be reclaimed, or null while its holder is legitimately alive. */
export function staleReason(holder, { now = Date.now(), host = hostname() } = {}) {
  if (!holder) return "no holder record";
  if (Date.parse(holder.expiresAt) < now) return "lease expired";
  if (holder.host !== host) return null; // another machine sharing the directory: only expiry can free it
  if (!processAlive(holder.pid)) return "holder process ended";
  const started = processStartTime(holder.pid);
  if (started && holder.processStart && started !== holder.processStart) return "PID reused by another process";
  return null;
}

/** The current holders, each with whether it is stale. Read-only. */
export function lockStatus(env = process.env) {
  const directory = lockDirectory(env);
  const holders = [];
  if (!existsSync(directory)) return { directory, holders };
  for (const name of readdirSync(directory)) {
    if (!name.startsWith("slot-")) continue;
    const holder = readHolder(join(directory, name));
    holders.push({ slot: name, ...(holder ?? {}), stale: staleReason(holder) });
  }
  return { directory, holders };
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Takes a slot, waiting at most `waitSeconds`. Returns { acquired, release(), slot, nested, waitedMs, holders }.
 * `nested` means an ancestor process already holds a slot (nothing is taken, release is a no-op).
 */
export function acquireHeavySlot({ label = "heavy job", root = null, settings = heavySettings(), env = process.env, waitSeconds = settings.waitSeconds, leaseSeconds = settings.leaseSeconds } = {}) {
  const noop = { acquired: true, release() {}, slot: null, waitedMs: 0 };
  if (!settings.enabled) return { ...noop, disabled: true };
  if (env[TOKEN_VARIABLE]) return { ...noop, nested: true, token: env[TOKEN_VARIABLE] };
  const directory = lockDirectory(env);
  mkdirSync(directory, { recursive: true });
  const slots = slotCount(settings);
  const token = randomUUID();
  const started = Date.now();
  const deadline = started + waitSeconds * 1000;
  for (;;) {
    for (let index = 0; index < slots; index += 1) {
      const slot = join(directory, `slot-${index}`);
      try {
        mkdirSync(slot);
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        const reason = staleReason(readHolder(slot));
        // A directory without a holder record may be one being created right now: give it a moment.
        if (reason && !(reason === "no holder record" && Date.now() - started < 2000)) rmSync(slot, { recursive: true, force: true });
        continue;
      }
      const holder = {
        token,
        label: String(label).slice(0, 200),
        root,
        host: hostname(),
        pid: process.pid,
        processStart: processStartTime(process.pid),
        acquiredAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + leaseSeconds * 1000).toISOString(),
      };
      writeFileSync(join(slot, "holder.json"), `${JSON.stringify(holder, null, 2)}\n`, { mode: 0o600 });
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        // Only our own slot: a reclaimed-and-retaken slot belongs to someone else now.
        if (readHolder(slot)?.token === token) rmSync(slot, { recursive: true, force: true });
      };
      return { acquired: true, release, slot: `slot-${index}`, token, waitedMs: Date.now() - started };
    }
    if (Date.now() >= deadline) {
      return { acquired: false, release() {}, slot: null, waitedMs: Date.now() - started, holders: lockStatus(env).holders.filter((item) => !item.stale) };
    }
    sleep(Math.min(2000, Math.max(50, deadline - Date.now())));
  }
}

/** Runs `action` while holding a slot; the slot is released on success, failure and exceptions. */
export function withHeavySlot(options, action) {
  const lease = acquireHeavySlot(options);
  if (!lease.acquired) return { acquired: false, lease };
  try {
    return { acquired: true, lease, value: action(lease) };
  } finally {
    lease.release();
  }
}

/** Environment for a child process that runs under the held slot (nested calls do not take another one). */
export function childEnv(lease, env = process.env) {
  return lease?.token ? { ...env, [TOKEN_VARIABLE]: lease.token } : env;
}

/** True while some live holder on this machine works on `root` (or on anything, when root is null). */
export function heavyJobRunning(root = null, env = process.env) {
  return lockStatus(env).holders.some((holder) => !holder.stale && holder.pid && (!root || !holder.root || holder.root === root));
}
