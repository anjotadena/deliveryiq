// Lifecycle of the Git worktrees DeliveryIQ creates: preflight, create or reuse, dependency state, size,
// cleanup eligibility and audit. An agent context is not a worktree: one workspace serves every sequential
// agent of a batch, and extra ones exist only while independent work really runs at the same time.
//
// Safety rules enforced here, not left to the model:
//   - only a worktree carrying DeliveryIQ's marker (lib/workspace-marker.mjs) is ever removed or trimmed;
//   - removal uses `git worktree remove` without --force and never deletes a branch;
//   - anything that cannot be proven safe is kept and reported with the reason.
// Registry: <state>/worktrees.json in the checkout that owns the delivery.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { freemem } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

import { stateDir, envVar } from "./paths.mjs";
import { loadConfig, loadContract, now, readJson, withLock, writeJsonAtomic } from "./task-store.mjs";
import { canonical, checkoutRoot, linkedGitDir, readMarker, writeMarker } from "./workspace-marker.mjs";

const GB = 1024 ** 3;
export const STATE_EXCLUDES = [":(exclude).claude/deliveryiq", ":(exclude).claude/asterweave", ":(exclude).claude/worktrees"];

// Regenerable directories, whatever the stack. They count only when Git also ignores them.
const DISPOSABLE = new Set(["node_modules", "dist", "build", "out", "target", "bin", "obj", "coverage", "vendor", "venv", ".venv", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".tox", ".next", ".nuxt", ".output", ".turbo", ".parcel-cache", ".cache", ".vite", ".svelte-kit", ".angular", ".gradle", ".dart_tool", ".nyc_output", "TestResults", "test-results", "playwright-report", "blob-report"]);
const DISPOSABLE_FILE = /(?:\.log|\.tsbuildinfo|\.pyc|\.eslintcache|^\.DS_Store|^Thumbs\.db)$/i;
const LOCKFILE = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|Gemfile\.lock|composer\.lock|go\.sum|packages\.lock\.json|gradle\.lockfile|pubspec\.lock|mix\.lock|Package\.resolved|Podfile\.lock)$/;
const MANIFEST = /(?:^|\/)(?:package\.json|requirements[\w.-]*\.txt|pyproject\.toml|go\.mod|Cargo\.toml|Gemfile|composer\.json|pom\.xml|build\.gradle(?:\.kts)?|Directory\.[\w.]*\.props|[\w.-]+\.(?:cs|fs)proj|pubspec\.yaml|mix\.exs)$/;

export function git(cwd, args, { allowFailure = false, timeout = 120_000, env, input } = {}) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", input, timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true, env: env ? { ...process.env, ...env } : process.env });
  if (result.status === 0) return result.stdout.replace(/\r?\n$/, "");
  if (allowFailure) return null;
  throw new Error(`git ${args.slice(0, 3).join(" ")} failed: ${(result.stderr || result.stdout || result.error?.message || "").trim().slice(0, 600)}`);
}

export const nul = (text) => (text ? text.split("\0").filter(Boolean) : []);
export const lines = (text) => (text ? text.split(/\r?\n/).filter(Boolean) : []);
const isInside = (parent, child) => {
  const path = relative(canonical(parent), canonical(child));
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
};

// ---------------------------------------------------------------------------------------------
// Settings and registry

const bounded = (value, min, max, fallback) => (typeof value === "number" && value >= min && value <= max ? value : fallback);

export function workspaceSettings(root) {
  const config = loadConfig(root).worktrees ?? {};
  const minFreeGb = bounded(config.minFreeGb, 1, 500, 5);
  return {
    minFreeGb, // never create a worktree that would leave less than this
    lowFreeGb: Math.max(minFreeGb, bounded(config.lowFreeGb, 1, 1000, 20)), // no parallel worktrees below this
    memoryPerAgentGb: bounded(config.memoryPerAgentGb, 1, 64, 2),
    autoCleanup: config.autoCleanup !== false,
  };
}

const registryFile = (root) => join(stateDir(root), "worktrees.json");

export function loadWorkspaces(root) {
  const value = readJson(registryFile(root), null);
  return Array.isArray(value?.entries) ? value.entries : [];
}

export function updateWorkspace(root, path, patch) {
  return withLock(root, () => {
    const entries = loadWorkspaces(root);
    const key = canonical(path);
    let entry = entries.find((item) => canonical(item.path) === key);
    if (!entry) {
      entry = { path: resolve(path), createdAt: now() };
      entries.push(entry);
    }
    Object.assign(entry, patch, { lastActivity: now() });
    // Removed entries are history; keep the recent ones for size estimates and reports.
    const removed = entries.filter((item) => item.status === "removed").slice(-30);
    writeJsonAtomic(registryFile(root), { version: 1, entries: entries.filter((item) => item.status !== "removed" || removed.includes(item)) });
    return entry;
  });
}

// ---------------------------------------------------------------------------------------------
// Resources

/** Free space at `path`. `null` means the platform cannot tell; it is never reported as zero or as enough. */
export function freeBytes(path) {
  if (typeof fs.statfsSync !== "function") return null; // Node < 18.15
  let target = resolve(path);
  while (!fs.existsSync(target) && dirname(target) !== target) target = dirname(target);
  try {
    const stats = fs.statfsSync(target);
    return stats.bavail * stats.bsize;
  } catch {
    return null;
  }
}

function availableMemory() {
  try {
    const match = fs.readFileSync("/proc/meminfo", "utf8").match(/^MemAvailable:\s+(\d+) kB/m);
    if (match) return Number(match[1]) * 1024;
  } catch {
    // Not Linux.
  }
  return freemem();
}

/** Expected size of one more worktree: the tracked files, or the largest size measured here before. */
export function estimateBytes(root, ref = "HEAD") {
  let tracked = 0;
  for (const line of lines(git(root, ["ls-tree", "-r", "-l", ref], { allowFailure: true }))) {
    const size = Number(line.split(/\s+/)[3]);
    if (Number.isFinite(size)) tracked += size;
  }
  const observed = Math.max(0, ...loadWorkspaces(root).map((entry) => entry.sizeBytes ?? 0));
  return { bytes: Math.max(tracked, observed), basis: observed > tracked ? "largest measured worktree" : "tracked files only" };
}

/** Pure: what the machine can afford. Parallel worktrees need both disk above the low mark and memory to spare. */
export function assessResources({ free, estimate, memory, settings }) {
  const after = free === null ? null : free - estimate;
  const level = after === null ? "unknown" : after < settings.minFreeGb * GB ? "critical" : after < settings.lowFreeGb * GB ? "low" : "ok";
  const byMemory = Math.max(0, Math.floor(memory / (settings.memoryPerAgentGb * GB)) - 1); // the first agent needs its share too
  const byDisk = level === "ok" ? Math.max(1, Math.floor((free - settings.lowFreeGb * GB) / Math.max(estimate, 1))) : 0;
  return { level, extraWorktrees: Math.min(byDisk, byMemory) };
}

export function resources(root, { ref = "HEAD" } = {}) {
  const settings = workspaceSettings(root);
  const free = freeBytes(worktreeHome(root));
  const estimate = estimateBytes(root, ref);
  const memory = availableMemory();
  return { ...assessResources({ free, estimate: estimate.bytes, memory, settings }), freeBytes: free, estimateBytes: estimate.bytes, estimateBasis: estimate.basis, memoryBytes: memory, limits: settings };
}

/** Apparent size of a directory. Links are not followed; hard-linked package stores are counted in full. */
export function measure(path, { budgetMs = 60_000 } = {}) {
  const deadline = Date.now() + budgetMs;
  const queue = [{ directory: resolve(path), artifact: false }];
  let bytes = 0;
  let artifactBytes = 0;
  let complete = true;
  while (queue.length) {
    if (Date.now() > deadline) {
      complete = false;
      break;
    }
    const { directory, artifact } = queue.pop();
    let entries;
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      complete = false;
      continue;
    }
    for (const entry of entries) {
      const full = join(directory, entry.name);
      if (entry.isDirectory()) queue.push({ directory: full, artifact: artifact || DISPOSABLE.has(entry.name) });
      else if (entry.isFile()) {
        try {
          const { size } = fs.lstatSync(full);
          bytes += size;
          if (artifact) artifactBytes += size;
        } catch {
          complete = false;
        }
      }
    }
  }
  return { bytes, artifactBytes, complete };
}

// ---------------------------------------------------------------------------------------------
// Create or reuse

export function worktreeHome(root) {
  const override = envVar("WORKTREE_ROOT"); // the user's environment, never repository configuration
  if (!override) return join(root, ".claude", "worktrees");
  return join(resolve(override), `${basename(root)}-${createHash("sha256").update(canonical(root)).digest("hex").slice(0, 6)}`);
}

// Keep the default location out of `git status` without editing a committed file.
function ignoreLocally(root, home) {
  if (!isInside(root, home)) return;
  if (git(root, ["check-ignore", "-q", relative(canonical(root), join(canonical(home), "x"))], { allowFailure: true }) !== null) return;
  const file = resolve(root, git(root, ["rev-parse", "--git-path", "info/exclude"]));
  fs.mkdirSync(dirname(file), { recursive: true });
  fs.appendFileSync(file, "\n# DeliveryIQ batch worktrees (local only)\n/.claude/worktrees/\n");
}

const branchExists = (cwd, branch) => git(cwd, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { allowFailure: true }) !== null;

// A checkout that was killed leaves Git's lock behind. Only for a worktree of ours that no agent has seen yet.
function dropStaleIndexLock(path) {
  const lock = join(linkedGitDir(path), "index.lock");
  let age;
  try {
    age = Date.now() - fs.statSync(lock).mtimeMs;
  } catch {
    return;
  }
  // Git does not touch the lock while it works, so it counts as stale only after the limit for one checkout (10 minutes).
  const running = `An earlier checkout of ${path} may still be running. If it is not, delete ${lock} or retry in 15 minutes.`;
  if (age < 15 * 60_000) throw new Error(running);
  try {
    fs.unlinkSync(lock);
  } catch {
    throw new Error(running);
  }
}

export function openWorkspace(root, { name, branch, baseSha, base = null, role, batchId, planId, available = null }) {
  const home = worktreeHome(root);
  const path = join(home, name);
  let registered = listLinked(root).some((entry) => canonical(entry.path) === canonical(path));
  if (registered && !fs.existsSync(path) && loadWorkspaces(root).some((entry) => canonical(entry.path) === canonical(path))) {
    // Its directory was deleted outside DeliveryIQ. Forget this one entry only; the branch keeps its commits.
    git(root, ["worktree", "remove", path]);
    registered = false;
  }
  if (registered) {
    const marker = readMarker(path);
    if (!marker || canonical(marker.stateRoot) !== canonical(root)) throw new Error(`A worktree already exists at ${path} and DeliveryIQ does not own it. Move it or choose another batch.`);
    if (marker.ready === false) dropStaleIndexLock(path);
    if (marker.ready === false) git(path, ["read-tree", "--reset", "-u", "HEAD"], { timeout: 600_000 }); // its checkout was interrupted before any agent saw it
    if (dirtyFiles(path).length) throw new Error(`The worktree at ${path} has uncommitted work; resolve it before reusing the workspace.`);
    if (git(path, ["symbolic-ref", "--short", "-q", "HEAD"], { allowFailure: true }) !== branch) git(path, branchExists(root, branch) ? ["switch", branch] : ["switch", "-c", branch, baseSha]);
    writeMarker(path, { ...marker, role, batchId, planId, guard: null, ready: true });
    updateWorkspace(root, path, { branch, base, role, batchId, planId, status: "active" });
    return { path, reused: true };
  }
  if (fs.existsSync(path)) throw new Error(`${path} exists but is not a registered worktree. Nothing was changed; inspect it first.`);
  const budget = available ?? resources(root, { ref: baseSha });
  if (budget.level === "critical") {
    const error = new Error(`Not enough disk space for a worktree: ${gb(budget.freeBytes)} free, about ${gb(budget.estimateBytes)} needed, and ${budget.limits.minFreeGb} GB must stay free. Run worktree.mjs sweep, or free space, then retry.`);
    error.code = "DELIVERYIQ_DISK";
    throw error;
  }
  ignoreLocally(root, home);
  fs.mkdirSync(home, { recursive: true });
  // Ownership is recorded before the slow part, so an interrupted checkout is recognized and finished later.
  git(root, ["worktree", "add", "--no-checkout", ...(branchExists(root, branch) ? [path, branch] : ["-b", branch, path, baseSha])]);
  const marker = writeMarker(path, { stateRoot: resolve(root), role, batchId, planId, createdAt: now(), guard: null, ready: false });
  updateWorkspace(root, path, { branch, base, role, batchId, planId, baseSha, status: "active", depsFingerprint: null, estimateBytes: budget.estimateBytes, sizeBytes: null, createdAt: now() });
  git(path, ["read-tree", "--reset", "-u", "HEAD"], { timeout: 600_000 });
  git(path, ["switch", "--quiet", branch], { allowFailure: true, timeout: 600_000 }); // runs the repository's post-checkout hook, as a plain checkout would
  writeMarker(path, { ...marker, ready: true });
  return { path, reused: false };
}

export const gb = (bytes) => (bytes === null || bytes === undefined ? "unknown" : `${(bytes / GB).toFixed(bytes < GB ? 2 : 1)} GB`);

export function dirtyFiles(path) {
  const status = git(path, ["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all", "--", ".", ...STATE_EXCLUDES], { allowFailure: true });
  if (status === null) throw new Error(`Git could not read the status of ${path}.`);
  return nul(status).map((line) => line.slice(3));
}

// ---------------------------------------------------------------------------------------------
// Dependencies: install once per dependency state, not once per agent

export function dependencyState(path) {
  const root = checkoutRoot(path);
  if (!root) throw new Error(`${path} is not inside a Git checkout.`);
  const owner = readMarker(root)?.stateRoot ?? root;
  const tracked = lines(git(root, ["ls-files", "--cached", "--others", "--exclude-standard"]));
  const locks = tracked.filter((file) => LOCKFILE.test(file));
  const inputs = [...new Set([...locks, ...tracked.filter((file) => MANIFEST.test(file))])].sort();
  if (!inputs.length) return { state: "none", root, owner, inputs: [], fingerprint: null, detail: "no dependency manifest found" };
  const hash = createHash("sha256");
  for (const file of inputs) {
    hash.update(`${file}\0`);
    try {
      hash.update(fs.readFileSync(join(root, file)));
    } catch {
      hash.update("missing");
    }
  }
  const fingerprint = hash.digest("hex").slice(0, 32);
  const recorded = loadWorkspaces(owner).find((entry) => canonical(entry.path) === canonical(root))?.depsFingerprint ?? null;
  const state = !recorded ? "unrecorded" : recorded === fingerprint ? "valid" : "stale";
  return { state, root, owner, inputs: inputs.slice(0, 20), locked: locks.length > 0, fingerprint, detail: state === "valid" ? "dependencies match the manifests: do not reinstall" : "install with the repository's own command and the package manager's normal shared cache, then record it" };
}

export function recordDependencies(path) {
  const current = dependencyState(path);
  if (!current.fingerprint) return current;
  updateWorkspace(current.owner, current.root, { depsFingerprint: current.fingerprint, depsRecordedAt: now() });
  return { ...current, state: "valid", detail: "recorded" };
}

// ---------------------------------------------------------------------------------------------
// Cleanup

export function listLinked(root) {
  const result = [];
  let current = null;
  for (const line of lines(git(root, ["worktree", "list", "--porcelain"]))) {
    if (line.startsWith("worktree ")) result.push((current = { path: line.slice(9), head: null, branch: null, locked: false, main: result.length === 0 }));
    else if (line.startsWith("HEAD ")) current.head = line.slice(5);
    else if (line.startsWith("branch ")) current.branch = line.slice(7).replace(/^refs\/heads\//, "");
    else if (line.startsWith("locked")) current.locked = true;
  }
  return result;
}

export const isAncestor = (root, commit, ref) => git(root, ["merge-base", "--is-ancestor", commit, ref], { allowFailure: true }) !== null;

const treeEntry = (root, ref, path) => git(root, ["rev-parse", "--verify", "--quiet", `${ref}:${path}`], { allowFailure: true });

/** True when `target` already contains every change of `head`, including after a squash or rebase merge. */
export function containsChanges(root, head, target) {
  if (isAncestor(root, head, target)) return true;
  if (git(root, ["config", "--get-regexp", "^merge\\..*\\.driver$"], { allowFailure: true })) {
    // A custom merge driver may drop changes silently, so a clean merge proves nothing: compare the files.
    const fork = git(root, ["merge-base", head, target], { allowFailure: true });
    return Boolean(fork) && nul(git(root, ["diff", "--name-only", "-z", "--no-renames", fork, head])).every((path) => treeEntry(root, head, path) === treeEntry(root, target, path));
  }
  // Merging `head` into `target` would change nothing. Git 2.38+; a conflict or an older Git means "not proven".
  const merged = git(root, ["merge-tree", "--write-tree", target, head], { allowFailure: true });
  return merged !== null && lines(merged)[0] === git(root, ["rev-parse", `${target}^{tree}`], { allowFailure: true });
}

export function baseRefs(root, base) {
  if (!base) return [];
  const name = base.replace(/^refs\/(?:heads|remotes)\//, "").replace(/^origin\//, "");
  return lines(git(root, ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes"], { allowFailure: true })).filter((ref) => ref === `refs/heads/${name}` || (ref.startsWith("refs/remotes/") && ref.replace(/^refs\/remotes\/[^/]+\//, "") === name));
}

/** The base branch refs, most authoritative first: what the local branch tracks, origin, local, other remotes. */
export function rankedBaseRefs(root, base) {
  const refs = baseRefs(root, base);
  const local = refs.find((ref) => ref.startsWith("refs/heads/"));
  const tracked = local ? git(root, ["for-each-ref", "--format=%(upstream)", local], { allowFailure: true }) : null;
  const rank = (ref) => (ref === tracked ? 0 : ref.startsWith("refs/remotes/origin/") ? 1 : ref === local ? 2 : 3);
  return refs.sort((a, b) => rank(a) - rank(b));
}

export const landedOn = (root, head, base) => baseRefs(root, base).find((ref) => containsChanges(root, head, ref)) ?? null;

/** "free", "busy", or "unknown" when the platform offers no reliable answer. */
export function usage(path) {
  if (process.platform === "win32") {
    // Windows refuses to rename a directory that a process has open or uses as its working directory.
    const probe = `${path}.diq-probe`;
    try {
      fs.renameSync(path, probe);
    } catch {
      return "busy";
    }
    for (let attempt = 0; ; attempt += 1) {
      try {
        fs.renameSync(probe, path);
        return "free";
      } catch (error) {
        if (attempt >= 50) throw new Error(`Could not restore ${path} from ${probe}: ${error.message}. Rename it back by hand; nothing was deleted.`);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
      }
    }
  }
  if (process.platform === "linux") {
    for (const pid of fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
      try {
        if (isInside(path, fs.readlinkSync(`/proc/${pid}/cwd`))) return "busy";
      } catch {
        // Another user's process, or one that just ended.
      }
    }
    return "free";
  }
  const result = spawnSync("lsof", ["-a", "-d", "cwd", "-Fn"], { encoding: "utf8", timeout: 10_000 });
  if (!result.stdout) return "unknown";
  return lines(result.stdout).some((line) => line.startsWith("n/") && isInside(path, line.slice(1))) ? "busy" : "free";
}

// Which of these paths Git ignores themselves, as opposed to only ignoring what is inside them.
function selfIgnored(path, candidates) {
  return new Set(candidates.length ? nul(git(path, ["check-ignore", "-z", "--stdin"], { allowFailure: true, input: `${[...new Set(candidates)].join("\0")}\0` })) : []);
}

// Everything Git ignores here, as whole directories where the directory itself is ignored and as single files
// otherwise. `--directory` also lists a directory that merely holds nothing but ignored files; those are opened up.
function ignoredEntries(path) {
  const list = (args) => {
    const output = git(path, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", ...args], { allowFailure: true });
    if (output === null) throw new Error(`Git could not list the ignored files of ${path}.`);
    return nul(output);
  };
  const entries = list(["--directory"]);
  const directories = entries.filter((entry) => entry.endsWith("/")).map((entry) => entry.slice(0, -1));
  const ignored = selfIgnored(path, directories);
  const open = directories.filter((entry) => !ignored.has(entry));
  const files = [...entries.filter((entry) => !entry.endsWith("/")), ...open.flatMap((entry) => list(["--", `:(literal)${entry}`]))];
  const ancestors = (file) => file.split("/").slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join("/")).filter((item) => DISPOSABLE.has(basename(item)));
  const ignoredAncestors = selfIgnored(path, files.flatMap(ancestors));
  return [
    ...directories.filter((entry) => ignored.has(entry)).map((entry) => ({ path: entry, directory: true, regenerable: DISPOSABLE.has(basename(entry)) })),
    ...files.map((entry) => ({ path: entry, directory: false, regenerable: DISPOSABLE_FILE.test(basename(entry)) || ancestors(entry).some((item) => ignoredAncestors.has(item)) })),
  ];
}

// Deletes a directory tree without ever following a link or junction out of it.
function removeTree(path) {
  const stats = fs.lstatSync(path);
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    try {
      fs.unlinkSync(path);
    } catch (error) {
      if (!["EPERM", "EACCES"].includes(error.code) || stats.isSymbolicLink()) throw error;
      fs.chmodSync(path, 0o600); // read-only files in package stores
      fs.unlinkSync(path);
    }
    return;
  }
  for (const name of fs.readdirSync(path)) removeTree(join(path, name));
  fs.rmdirSync(path);
}

/** Ignored files that a removal would destroy and that nothing can regenerate (for example a local .env). */
export function preciousIgnored(root, path) {
  return ignoredEntries(path).filter((entry) => {
    if (entry.regenerable) return false;
    try {
      // A copy of a file the owning checkout still has is not lost.
      if (!entry.directory && root && fs.readFileSync(join(root, entry.path)).equals(fs.readFileSync(join(path, entry.path)))) return false;
    } catch {
      // It exists only here.
    }
    return true;
  }).map((entry) => (entry.directory ? `${entry.path}/` : entry.path)).slice(0, 20);
}

// Checks, gate and completion of an open contract still need the code.
function contractUses(root, path) {
  const contract = loadContract(root);
  return ["active", "blocked"].includes(contract?.status) && Boolean(contract.workspace) && canonical(contract.workspace) === canonical(path);
}

/** Why one managed worktree may not be removed; an empty list means every check passed. */
export function removalBlockers(root, entry, { probe = true } = {}) {
  const linked = listLinked(root).find((item) => canonical(item.path) === canonical(entry.path));
  if (!linked) return ["Git does not list this worktree"];
  const marker = readMarker(entry.path);
  if (!marker || canonical(marker.stateRoot) !== canonical(root)) return ["DeliveryIQ does not own this worktree"];
  const blockers = [];
  if (!workspaceSettings(root).autoCleanup) blockers.push("repository policy turns automatic cleanup off (worktrees.autoCleanup)");
  if (linked.locked) blockers.push("the worktree is locked");
  if (!["landed", "integrated"].includes(entry.status)) blockers.push(entry.status === "delivered" ? "its pull request has not landed yet" : `its work is ${entry.status}, not landed`);
  const dirty = dirtyFiles(entry.path);
  if (dirty.length) blockers.push(`${dirty.length} uncommitted or untracked file(s): ${dirty.slice(0, 3).join(", ")}`);
  if (!linked.branch) blockers.push("detached HEAD: its commits may not be on any branch");
  if (entry.status === "integrated" && !(entry.integratedInto && isAncestor(root, linked.head, entry.integratedInto))) blockers.push("its commits are not all in the batch branch");
  if (entry.status === "landed" && entry.landedHead !== linked.head && !landedOn(root, linked.head, entry.base)) blockers.push("it has commits made after the delivery landed");
  if (contractUses(root, entry.path)) blockers.push("the task contract that works in it is still open; complete or abandon it first");
  if (git(entry.path, ["ls-files", "--others", "--", ".claude/deliveryiq", ".claude/asterweave"], { allowFailure: true })) blockers.push("workflow state was written inside it (.claude/deliveryiq)");
  const precious = preciousIgnored(root, entry.path);
  if (precious.length) blockers.push(`ignored files that cannot be regenerated: ${precious.slice(0, 3).join(", ")}`);
  if (!blockers.length && probe) {
    if (isInside(entry.path, process.cwd())) blockers.push("this command runs inside it");
    else {
      const state = usage(entry.path);
      if (state === "busy") blockers.push("a process is using it");
      else if (state === "unknown" && Date.now() - Date.parse(entry.lastActivity ?? 0) < 15 * 60_000) blockers.push("recently active, and this platform cannot show whether a process uses it");
    }
  }
  return blockers;
}

/** Deletes ignored, regenerable directories of an idle managed worktree; its source and commits stay. */
export function trimWorkspace(root, entry) {
  const marker = readMarker(entry.path);
  if (!marker || canonical(marker.stateRoot) !== canonical(root)) throw new Error("DeliveryIQ does not own this worktree.");
  if (entry.status === "active") throw new Error("The worktree is active.");
  if (isInside(entry.path, process.cwd()) || usage(entry.path) !== "free") return { path: entry.path, trimmed: [], skipped: "in use" };
  const trimmed = ignoredEntries(entry.path).filter((item) => item.directory && item.regenerable).map((item) => `${item.path}/`);
  for (const item of trimmed) removeTree(join(entry.path, item));
  if (trimmed.length) updateWorkspace(root, entry.path, { depsFingerprint: null, sizeBytes: null });
  return { path: entry.path, trimmed };
}

/** Removes every managed worktree whose work is provably safe elsewhere. Branches are kept. */
export function sweep(root, { dryRun = false, only = null } = {}) {
  const removed = [];
  const kept = [];
  const trimmed = [];
  const before = freeBytes(root);
  const entries = loadWorkspaces(root).filter((item) => item.status !== "removed" && item.role !== "checkout" && (!only || only(item)));
  for (let entry of entries) {
    try {
      // A probe (see `usage`) that was cut off between its two renames left the worktree under its probe name.
      if (!fs.existsSync(entry.path) && fs.existsSync(`${entry.path}.diq-probe`)) {
        if (dryRun) {
          kept.push({ path: entry.path, status: entry.status, batchId: entry.batchId, blockers: ["it was left under its probe name; a sweep restores it"] });
          continue;
        }
        fs.renameSync(`${entry.path}.diq-probe`, entry.path);
      }
      if (!fs.existsSync(entry.path)) {
        if (!dryRun) updateWorkspace(root, entry.path, { status: "removed", removedAt: now(), note: "directory was already gone" });
        continue;
      }
      if (entry.status === "delivered") {
        const head = git(entry.path, ["rev-parse", "HEAD"]);
        const ref = landedOn(root, head, entry.base); // judged by the current head, so a later commit must have landed too
        if (ref) entry = dryRun ? { ...entry, status: "landed", landedHead: head } : updateWorkspace(root, entry.path, { status: "landed", landedHead: head, landedOn: ref });
      }
      const blockers = removalBlockers(root, entry, { probe: !dryRun });
      if (blockers.length) {
        kept.push({ path: entry.path, status: entry.status, batchId: entry.batchId, blockers });
        if (!dryRun && entry.status === "delivered" && workspaceSettings(root).autoCleanup && ["low", "critical"].includes(resources(root).level)) {
          const result = trimWorkspace(root, entry);
          if (result.trimmed.length) trimmed.push(result);
        }
        continue;
      }
      const sizeBytes = entry.sizeBytes ?? (dryRun ? null : measure(entry.path, { budgetMs: 20_000 }).bytes);
      if (!dryRun) {
        git(root, ["worktree", "remove", resolve(entry.path)], { timeout: 600_000 });
        // Git for Windows can report success and leave linked package directories. All that is left is ignored and regenerable.
        if (fs.existsSync(entry.path)) removeTree(entry.path);
        updateWorkspace(root, entry.path, { status: "removed", removedAt: now(), sizeBytes });
      }
      removed.push({ path: entry.path, branch: entry.branch, batchId: entry.batchId, sizeBytes });
    } catch (error) {
      kept.push({ path: entry.path, status: entry.status, batchId: entry.batchId, blockers: [error.message] });
    }
  }
  return { dryRun, removed, kept, trimmed, freeBytesBefore: before, freeBytesAfter: freeBytes(root) };
}

// ---------------------------------------------------------------------------------------------
// Audit: read-only, and it covers worktrees DeliveryIQ did not create

/** The branch pull requests normally target: the remote's default, else a local main or master. */
export function defaultBase(root) {
  const head = git(root, ["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"], { allowFailure: true });
  return head ? head.replace(/^origin\//, "") : ["main", "master"].find((name) => baseRefs(root, name).length) ?? null;
}

export function classify(path, { sizes = false } = {}) {
  const item = { path, class: "unknown-ownership", owner: null, branch: null, evidence: [], eligible: false };
  const directory = linkedGitDir(path);
  if (!directory) return { ...item, class: "not-a-worktree" };
  if (sizes) item.size = measure(path, { budgetMs: 180_000 });
  if (!fs.existsSync(directory)) return { ...item, class: "orphaned", evidence: [`its Git directory ${directory} no longer exists`] };
  const root = dirname(resolve(directory, fs.readFileSync(join(directory, "commondir"), "utf8").trim()));
  const marker = readMarker(path);
  const entry = marker ? loadWorkspaces(marker.stateRoot).find((candidate) => canonical(candidate.path) === canonical(path)) : null;
  const head = git(path, ["rev-parse", "HEAD"], { allowFailure: true });
  item.repository = root;
  item.owner = marker ? "deliveryiq" : null;
  item.branch = git(path, ["symbolic-ref", "--short", "-q", "HEAD"], { allowFailure: true });
  item.lastCommit = git(path, ["log", "-1", "--format=%cs %h"], { allowFailure: true });
  let dirty;
  try {
    dirty = dirtyFiles(path);
  } catch (error) {
    return { ...item, class: "dirty-or-unpreserved", evidence: [error.message] };
  }
  const holders = head ? lines(git(path, ["for-each-ref", "--contains", head, "--format=%(refname)", "refs/heads", "refs/remotes"], { allowFailure: true })) : [];
  const landed = head ? landedOn(root, head, entry?.base ?? defaultBase(root)) : null;
  item.evidence.push(landed ? `every change is already in ${landed.replace(/^refs\/(?:heads|remotes)\//, "")}` : "not shown to be in the default branch by local refs");
  if (holders.some((ref) => ref.startsWith("refs/remotes/"))) item.evidence.push("its commits are on a remote branch");
  if (dirty.length) item.evidence.push(`${dirty.length} uncommitted or untracked file(s)`);
  const precious = preciousIgnored(root, path);
  if (precious.length) item.evidence.push(`ignored files found only here: ${precious.slice(0, 3).join(", ")}`);
  Object.assign(item, { landed: Boolean(landed), dirtyFiles: dirty.length, preciousIgnored: precious.length });
  if (dirty.length || !holders.length) return { ...item, class: "dirty-or-unpreserved" };
  if (!marker) return item;
  if (!entry || entry.status === "active") return { ...item, class: "active" };
  if (["failed", "blocked", "abandoned"].includes(entry.status)) return { ...item, class: "failed-recoverable" };
  const blockers = removalBlockers(marker.stateRoot, entry, { probe: false });
  if (blockers.length) return { ...item, class: entry.status === "delivered" ? "active" : "failed-recoverable", evidence: [...item.evidence, ...blockers] };
  return { ...item, class: "completed-safe", eligible: true };
}

/** Audits the linked worktrees of `root` plus every worktree directly inside the given folders. */
export function audit(root, { folders = [], sizes = false } = {}) {
  const paths = new Map();
  const add = (path) => paths.set(canonical(path), resolve(path));
  const missingDirectories = [];
  if (checkoutRoot(root)) {
    for (const entry of listLinked(root)) {
      if (entry.main) continue;
      if (fs.existsSync(entry.path)) add(entry.path);
      else missingDirectories.push(entry.path);
    }
  }
  for (const folder of folders) {
    for (const child of fs.readdirSync(resolve(folder), { withFileTypes: true })) {
      const path = join(resolve(folder), child.name);
      if (child.isDirectory() && linkedGitDir(path)) add(path);
    }
  }
  const worktrees = [...paths.values()].map((path) => classify(path, { sizes }));
  const counts = {};
  for (const item of worktrees) counts[item.class] = (counts[item.class] ?? 0) + 1;
  return { freeBytes: freeBytes(root), counts, missingDirectories, worktrees };
}
