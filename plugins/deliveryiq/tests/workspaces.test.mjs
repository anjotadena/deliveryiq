import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { verifyScaffold } from "../scripts/scaffold-repo.mjs";
import { handoffsRoot } from "../scripts/handoff-state.mjs";
import { initialize, loadState } from "../scripts/graph-state.mjs";
import { initContract } from "../scripts/task-contract.mjs";
import { codeRoot, findRoot } from "../scripts/lib/task-store.mjs";
import { MARKER_FILE, canonical, linkedGitDir, readMarker, writeMarker } from "../scripts/lib/workspace-marker.mjs";
import { assessResources, audit, containsChanges, dependencyState, loadWorkspaces, openWorkspace, recordDependencies, removalBlockers, sweep, trimWorkspace, updateWorkspace } from "../scripts/lib/workspaces.mjs";
import { cleanup, git, makeRepo, run } from "./task-fixture.mjs";

const GB = 1024 ** 3;
const plenty = { level: "ok", freeBytes: 500 * GB, estimateBytes: 1, limits: { minFreeGb: 5 } };
const settings = { minFreeGb: 5, lowFreeGb: 20, memoryPerAgentGb: 2, autoCleanup: true };

function repo(extra = {}) {
  const root = makeRepo({ extra: { ".gitignore": ".claude/deliveryiq/\nnode_modules/\ndist/\n.env\n*.log\n", "package-lock.json": "{}\n", ...extra } });
  writeFileSync(join(root, ".gitignore"), ".claude/deliveryiq/\nnode_modules/\ndist/\n.env\n*.log\n");
  git(root, "branch", "-M", "main");
  git(root, "add", "-A");
  git(root, "commit", "-q", "--allow-empty", "-m", "ignore");
  return root;
}

const openBatch = (root, name = "one") => openWorkspace(root, { name, branch: `deliveryiq/batch/${name}`, baseSha: git(root, "rev-parse", "HEAD"), base: "main", role: "batch", batchId: "B1", planId: "00000000", available: plenty }).path;

function change(workspace, file = "feature.txt") {
  writeFileSync(join(workspace, file), "feature\n");
  git(workspace, "add", "-A");
  git(workspace, "commit", "-q", "-m", "feature");
  return git(workspace, "rev-parse", "HEAD");
}

// A worktree whose batch was delivered and whose pull request has been merged.
function landed(root, name) {
  const path = openBatch(root, name);
  const head = change(path, `${name}.txt`);
  updateWorkspace(root, path, { status: "delivered", deliveredHead: head });
  git(root, "merge", "-q", "--no-edit", `deliveryiq/batch/${name}`);
  return path;
}

test("resources: disk and memory decide how many extra worktrees are allowed", () => {
  const assess = (free, memory = 64) => assessResources({ free: free === null ? null : free * GB, estimate: 2 * GB, memory: memory * GB, settings });
  assert.deepEqual(assess(200), { level: "ok", extraWorktrees: 31 });
  assert.deepEqual(assess(200, 4), { level: "ok", extraWorktrees: 1 });
  assert.deepEqual(assess(200, 3), { level: "ok", extraWorktrees: 0 });
  assert.deepEqual(assess(15), { level: "low", extraWorktrees: 0 });
  assert.deepEqual(assess(6), { level: "critical", extraWorktrees: 0 });
  assert.deepEqual(assess(null), { level: "unknown", extraWorktrees: 0 }, "unknown is never treated as enough");
});

test("a worktree is refused before anything is created when it would not leave enough space", () => {
  const root = repo();
  try {
    assert.throws(() => openWorkspace(root, { name: "x", branch: "x", baseSha: "HEAD", role: "batch", available: { ...plenty, level: "critical" } }), (error) => error.code === "DELIVERYIQ_DISK" && /Not enough disk space/.test(error.message));
    assert.equal(existsSync(join(root, ".claude", "worktrees")), false);
  } finally {
    cleanup(root);
  }
});

test("a landed worktree is removed, its branch kept; merge, squash and rebase are all recognised", () => {
  const root = repo();
  try {
    const path = landed(root, "one");
    assert.deepEqual(sweep(root, { dryRun: true }).removed.map((item) => item.path), [path]);
    assert.ok(existsSync(path), "a dry run removes nothing");
    const result = sweep(root);
    assert.equal(result.removed.length, 1, JSON.stringify(result.kept));
    assert.ok(result.removed[0].sizeBytes > 0);
    assert.equal(existsSync(path), false);
    assert.ok(git(root, "rev-parse", "deliveryiq/batch/one"));
    git(root, "switch", "-q", "-c", "side");
    const head = change(root, "side.txt");
    git(root, "switch", "-q", "main");
    assert.equal(containsChanges(root, head, "main"), false);
    change(root, "meanwhile.txt");
    git(root, "cherry-pick", head);
    assert.equal(containsChanges(root, head, "main"), true);
  } finally {
    cleanup(root);
  }
});

test("nothing that could be lost is removed: untracked files, late commits, a local .env, a lock, policy", () => {
  const root = repo();
  try {
    const cases = {
      untracked: [(path) => writeFileSync(join(path, "notes.txt"), "mine"), /uncommitted or untracked/],
      late: [(path) => change(path, "afterwards.txt"), /not landed yet/],
      env: [(path) => writeFileSync(join(path, ".env"), "LOCAL=1"), /cannot be regenerated: \.env/],
      locked: [(path) => git(root, "worktree", "lock", path), /locked/],
    };
    for (const [name, [spoil, reason]] of Object.entries(cases)) {
      const path = landed(root, name);
      spoil(path);
      const { removed, kept } = sweep(root, { only: (entry) => entry.path === path });
      assert.equal(removed.length, 0, name);
      assert.match(kept[0].blockers.join("; "), reason);
      assert.ok(existsSync(path));
    }
    const safe = landed(root, "safe");
    writeFileSync(join(root, ".env"), "SHARED=1");
    writeFileSync(join(safe, ".env"), "SHARED=1"); // a copy of what the main checkout still has
    mkdirSync(join(safe, "node_modules"), { recursive: true });
    writeFileSync(join(safe, "node_modules", "x.js"), "x");
    writeFileSync(join(safe, "debug.log"), "x");
    writeFileSync(join(root, ".claude", "deliveryiq.json"), JSON.stringify({ version: 1, worktrees: { autoCleanup: false } }));
    const only = (entry) => entry.path === safe;
    assert.match(sweep(root, { only }).kept[0].blockers.join(), /policy/);
    rmSync(join(root, ".claude", "deliveryiq.json"));
    assert.equal(sweep(root, { only }).removed.length, 1);
  } finally {
    cleanup(root);
  }
});

test("a worktree that a running process uses is kept", { skip: !["win32", "linux"].includes(process.platform) }, async () => {
  const root = repo();
  const path = landed(root, "busy");
  const child = spawn(process.execPath, ["-e", "console.log('up'); setInterval(() => {}, 1000)"], { cwd: path, stdio: ["ignore", "pipe", "ignore"] });
  try {
    await new Promise((ready) => child.stdout.once("data", ready));
    assert.match(sweep(root).kept[0].blockers.join(), /a process is using it/);
    assert.ok(existsSync(join(path, "busy.txt")));
  } finally {
    child.kill();
    await new Promise((gone) => child.once("exit", gone));
  }
  try {
    assert.equal(sweep(root).removed.length, 1);
  } finally {
    cleanup(root);
  }
});

test("a worktree without DeliveryIQ's marker is never removed, even when the registry lists it", () => {
  const root = repo();
  const path = join(realpathSync.native(tmpdir()), `deliveryiq-foreign-${process.pid}-${Date.now()}`);
  try {
    git(root, "worktree", "add", "-q", "-b", "mine", path);
    updateWorkspace(root, path, { status: "landed", landedHead: git(path, "rev-parse", "HEAD"), role: "batch" });
    assert.deepEqual(sweep(root).kept[0].blockers, ["DeliveryIQ does not own this worktree"]);
    assert.throws(() => trimWorkspace(root, { path, status: "delivered" }), /does not own/);
    assert.ok(existsSync(path));
    const report = audit(root).worktrees[0];
    assert.equal(report.class, "unknown-ownership");
    assert.equal(report.landed, true);
    assert.equal(report.eligible, false);
  } finally {
    git(root, "worktree", "remove", path);
    cleanup(root);
  }
});

test("the marker is bound to one path and to Git's private directory", () => {
  const root = repo();
  try {
    const path = openBatch(root);
    assert.equal(readMarker(path).role, "batch");
    assert.ok(existsSync(join(linkedGitDir(path), MARKER_FILE)));
    assert.equal(git(path, "status", "--porcelain", "--ignored"), "");
    assert.equal(readMarker(root), null);
    const moved = `${path}-moved`;
    git(root, "worktree", "move", path, moved);
    assert.equal(readMarker(moved), null);
  } finally {
    cleanup(root);
  }
});

test("dependencies are reinstalled only when a manifest or lockfile changed", () => {
  const root = repo();
  try {
    const path = openBatch(root);
    assert.equal(dependencyState(path).state, "unrecorded");
    recordDependencies(path);
    change(path, "code.txt");
    assert.equal(dependencyState(join(path, "src")).state, "valid");
    writeFileSync(join(path, "package-lock.json"), "{\"changed\":true}\n");
    assert.equal(dependencyState(path).state, "stale");
    assert.equal(run(path, "worktree.mjs", ["deps", path, "--record"]).json.state, "valid");
    assert.equal(run(path, "worktree.mjs", ["deps", path]).json.state, "valid");
  } finally {
    cleanup(root);
  }
});

test("trim frees regenerable directories of an idle worktree and leaves its source", () => {
  const root = repo();
  try {
    const path = openBatch(root);
    const head = change(path);
    for (const name of ["node_modules", "dist"]) {
      mkdirSync(join(path, name));
      writeFileSync(join(path, name, "x"), "x");
    }
    writeFileSync(join(path, ".env"), "LOCAL=1");
    const entry = () => loadWorkspaces(root)[0];
    assert.throws(() => trimWorkspace(root, entry()), /active/);
    updateWorkspace(root, path, { status: "delivered", deliveredHead: head });
    assert.deepEqual(trimWorkspace(root, entry()).trimmed.sort(), ["dist/", "node_modules/"]);
    assert.ok(existsSync(join(path, "feature.txt")) && existsSync(join(path, ".env")));
  } finally {
    cleanup(root);
  }
});

test("audit classifies active, finished, failed, dirty and orphaned worktrees in a folder and changes nothing", () => {
  const root = repo();
  const folder = mkdtempSync(join(realpathSync.native(tmpdir()), "deliveryiq-audit-"));
  try {
    landed(root, "finished");
    sweep(root, { dryRun: true });
    updateWorkspace(root, join(root, ".claude", "worktrees", "finished"), { status: "landed", landedHead: git(root, "rev-parse", "deliveryiq/batch/finished") });
    openBatch(root, "active");
    updateWorkspace(root, openBatch(root, "failed"), { status: "blocked" });
    writeFileSync(join(openBatch(root, "dirty"), "x.txt"), "x");
    mkdirSync(join(folder, "orphan"));
    writeFileSync(join(folder, "orphan", ".git"), `gitdir: ${join(folder, "gone")}\n`);
    mkdirSync(join(folder, "plain"));
    const report = audit(root, { folders: [folder], sizes: true });
    assert.deepEqual(report.counts, { "completed-safe": 1, active: 1, "failed-recoverable": 1, "dirty-or-unpreserved": 1, orphaned: 1 });
    assert.ok(report.worktrees.every((item) => item.size.bytes > 0));
    assert.equal(loadWorkspaces(root).length, 4);
    assert.match(removalBlockers(root, loadWorkspaces(root).find((entry) => entry.status === "blocked")).join(), /its work is blocked/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
    cleanup(root);
  }
});

test("batch and worktree settings are validated and bounded", () => {
  const errors = (config) => {
    const root = makeRepo({ config: { version: 1, ...config } });
    try {
      return verifyScaffold(root).errors;
    } finally {
      cleanup(root);
    }
  };
  assert.deepEqual(errors({ batch: { mode: "batch", workspace: "checkout", maxParallel: 3 }, worktrees: { minFreeGb: 10, lowFreeGb: 40, autoCleanup: false } }), []);
  const found = errors({ batch: { mode: "hotfix", maxParallel: 50, extra: 1 }, worktrees: { minFreeGb: 0, root: "/" } }).join("\n");
  for (const expected of [/batch\.mode must be one of/, /batch\.maxParallel/, /unsupported field extra/, /worktrees\.minFreeGb/, /unsupported field root/]) assert.match(found, expected);
});

test("a source directory with a build-like name keeps its local files; only directories Git ignores are regenerable", () => {
  const root = repo({ "bin/tool.sh": "x\n", "build/rules.mk": "x\n" });
  try {
    writeFileSync(join(root, ".gitignore"), ".env\n*.local\nnode_modules/\n.claude/deliveryiq/\n");
    git(root, "commit", "-qam", "ignore rules");
    const path = landed(root, "one");
    writeFileSync(join(path, "bin", ".env"), "A=1");
    writeFileSync(join(path, "build", "prod.local"), "B=1");
    mkdirSync(join(path, "dist"));
    writeFileSync(join(path, "dist", "only.local"), "C=1"); // dist/ itself is not ignored here
    mkdirSync(join(path, "node_modules"));
    writeFileSync(join(path, "node_modules", "x.js"), "x");
    const { removed, kept } = sweep(root);
    assert.equal(removed.length, 0);
    assert.match(kept[0].blockers.join(), /cannot be regenerated/);
    assert.deepEqual(trimWorkspace(root, loadWorkspaces(root)[0]).trimmed, ["node_modules/"]);
    for (const file of ["bin/.env", "build/prod.local", "dist/only.local"]) assert.ok(existsSync(join(path, file)), file);
  } finally {
    cleanup(root);
  }
});

test("trim and removal never follow a link out of the worktree", (t) => {
  const root = repo();
  const outside = mkdtempSync(join(realpathSync.native(tmpdir()), "deliveryiq-outside-"));
  try {
    writeFileSync(join(outside, "keep.txt"), "mine");
    const path = landed(root, "one");
    mkdirSync(join(path, "node_modules"));
    try {
      symlinkSync(outside, join(path, "node_modules", "linked"), "junction");
    } catch (error) {
      return t.skip(error.message);
    }
    assert.equal(sweep(root).removed.length, 1);
    assert.equal(existsSync(path), false);
    assert.equal(readFileSync(join(outside, "keep.txt"), "utf8"), "mine");
  } finally {
    cleanup(root);
    rmSync(outside, { recursive: true, force: true });
  }
});

test("a custom merge driver cannot make unmerged work look landed", () => {
  const root = repo({ ".gitattributes": "*.txt merge=ours\n" });
  try {
    git(root, "config", "merge.ours.driver", "true");
    writeFileSync(join(root, "a.txt"), "1\n");
    git(root, "add", "-A");
    git(root, "commit", "-qm", "a");
    git(root, "switch", "-qc", "side");
    writeFileSync(join(root, "a.txt"), "side\n");
    git(root, "commit", "-qam", "side");
    const head = git(root, "rev-parse", "HEAD");
    git(root, "switch", "-q", "main");
    writeFileSync(join(root, "a.txt"), "main\n");
    git(root, "commit", "-qam", "main");
    assert.equal(containsChanges(root, head, "main"), false);
    writeFileSync(join(root, "a.txt"), "side\n");
    git(root, "commit", "-qam", "squashed");
    assert.equal(containsChanges(root, head, "main"), true);
  } finally {
    cleanup(root);
  }
});

test("a deleted or half-created workspace is restored; an interrupted probe is undone", () => {
  const root = repo();
  try {
    const path = openBatch(root);
    change(path);
    rmSync(path, { recursive: true, force: true });
    assert.equal(openBatch(root), path);
    assert.ok(existsSync(join(path, "feature.txt")), "the branch still had the commit");
    const marker = readMarker(path);
    writeMarker(path, { ...marker, ready: false });
    rmSync(join(path, "feature.txt"));
    const lock = join(linkedGitDir(path), "index.lock"); // what a killed checkout leaves behind
    writeFileSync(lock, "");
    assert.throws(() => openBatch(root), /may still be running/);
    utimesSync(lock, new Date(Date.now() - 1_200_000), new Date(Date.now() - 1_200_000));
    openBatch(root);
    assert.ok(existsSync(join(path, "feature.txt")));
    writeFileSync(join(path, "draft.txt"), "mine");
    renameSync(path, `${path}.diq-probe`);
    sweep(root);
    assert.equal(readFileSync(join(path, "draft.txt"), "utf8"), "mine");
  } finally {
    cleanup(root);
  }
});

test("a workspace is kept while its contract is open or while it holds workflow state", () => {
  const root = repo();
  try {
    const path = landed(root, "one");
    initContract({ outcome: "x", criteria: [{ id: "AC1", text: "x" }], workspace: path }, root);
    assert.match(sweep(root).kept[0].blockers.join(), /contract .* still open/);
    rmSync(join(root, ".claude", "deliveryiq", "contract.json"));
    mkdirSync(join(path, ".claude", "deliveryiq"), { recursive: true });
    writeFileSync(join(path, ".claude", "deliveryiq", "x.md"), "x");
    assert.match(sweep(root).kept[0].blockers.join(), /workflow state/);
    rmSync(join(path, ".claude", "deliveryiq"), { recursive: true });
    assert.equal(sweep(root).removed.length, 1);
  } finally {
    cleanup(root);
  }
});

test("scripts started inside a managed worktree use the state of the checkout that owns it", () => {
  const root = repo();
  try {
    for (const role of ["batch", "parallel"]) {
      const { path } = openWorkspace(root, { name: role, branch: role, baseSha: git(root, "rev-parse", "HEAD"), base: "main", role, batchId: "B1", planId: "00000000", available: plenty });
      assert.equal(canonical(findRoot(path)), canonical(root));
      assert.equal(canonical(handoffsRoot(path)), canonical(handoffsRoot(root)));
      assert.equal(run(path, "task-contract.mjs", ["init", "--outcome", "x", "--force"]).status, 0);
      assert.equal(canonical(codeRoot(root)), canonical(root), "the gate judges the contract's code wherever it is asked from");
      const payload = join(root, ".claude", "deliveryiq", "payload.json");
      writeFileSync(payload, JSON.stringify({ goal: "x", nextAction: "z" }));
      const handoff = run(path, "handoff-state.mjs", ["write", "--file", payload, "--task", `from-${role}`]);
      assert.equal(handoff.status, 0, handoff.stderr);
      assert.ok(existsSync(join(handoffsRoot(root), `from-${role}`)));
    }
    initialize({ goal: "g", cwd: root });
    assert.equal(loadState(join(root, ".claude", "worktrees", "batch")).goal, "g");
  } finally {
    cleanup(root);
  }
});

test("a missing path under a link has the same identity as under its real parent, and the worktree folder stays ignored there", (t) => {
  const root = repo();
  const links = mkdtempSync(join(realpathSync.native(tmpdir()), "deliveryiq-link-"));
  const alias = join(links, "alias");
  try {
    try {
      symlinkSync(root, alias, "junction");
    } catch (error) {
      return t.skip(error.message);
    }
    assert.equal(canonical(join(alias, "no", "such")), canonical(join(root, "no", "such")));
    const path = openBatch(alias);
    assert.equal(git(root, "status", "--porcelain"), "");
    rmSync(path, { recursive: true, force: true });
    openBatch(alias);
    assert.ok(existsSync(join(path, ".gitignore")));
    const exclude = readFileSync(join(root, ".git", "info", "exclude"), "utf8");
    assert.equal(exclude.split("/.claude/worktrees/").length, 2, "the local ignore rule is written once");
  } finally {
    rmSync(links, { recursive: true, force: true });
    cleanup(root);
  }
});
