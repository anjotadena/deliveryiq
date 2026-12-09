// Backward compatibility with the former product name (Asterweave -> DeliveryIQ): legacy adapter, user directory,
// environment variables, persisted identity strings, the deprecated `asterweave` bin and the shell guard.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { readCredentials, normalizeReference } from "../src/auth/credentials.mjs";
import { configView, resolveConfig, resolveModelConfig } from "../src/config.mjs";
import { adapterRelativePath, envSource, envValue, legacyEnvName, withLegacyEnvTwins } from "../src/legacy.mjs";
import { resolveUserDir, userDirCandidates, userFilePath } from "../src/paths.mjs";
import { agentContextMarker } from "../src/runtime/approvals.mjs";
import { memoryDir } from "../src/runtime/memory/db.mjs";
import { stripMemorySections } from "../src/runtime/memory/claude-import.mjs";
import { quoteContent } from "../src/runtime/memory/context.mjs";
import { pipelineConfigPath, readAdapterChecks, readUserPolicy } from "../src/runtime/pipeline/required.mjs";
import { resolveSkill } from "../src/runtime/skills.mjs";
import { createWorktree, listWorktrees, LEGACY_WORKTREE_MARKER_FILE, planWorktree, WORKTREE_MARKER_FILE } from "../src/runtime/worktree.mjs";
import { classifyExecutableConfig, computeTrustHash, GOVERNING_FILES, grantTrust, repositoryIdentity, TRUST_FILES, trustStatus } from "../src/trust.mjs";
import { classifyShell, evaluate } from "./guard-fixture.mjs";
import { cleanupTemp, git, makeClone, tempDir } from "./repo-fixture.mjs";

const madeDirs = [];
after(() => {
  cleanupTemp();
  for (const dir of madeDirs) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});
const base = () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "aw-legacy-")));
  madeDirs.push(dir);
  return dir;
};
const put = (repo, relative, text) => {
  const file = join(repo, ...relative.split("/"));
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text);
};
const json = (value) => JSON.stringify(value);

// Environment ----------------------------------------------------------------------------------------

test("envValue falls back to the ASTERWEAVE_ twin; the new name wins; empty counts as unset", () => {
  assert.equal(legacyEnvName("DELIVERYIQ_MODEL_EFFORT"), "ASTERWEAVE_MODEL_EFFORT");
  assert.equal(legacyEnvName("PATH"), null);
  assert.equal(envValue({ ASTERWEAVE_RUN_ID: "old" }, "DELIVERYIQ_RUN_ID"), "old");
  assert.equal(envValue({ DELIVERYIQ_RUN_ID: "new", ASTERWEAVE_RUN_ID: "old" }, "DELIVERYIQ_RUN_ID"), "new");
  assert.equal(envValue({ DELIVERYIQ_RUN_ID: "", ASTERWEAVE_RUN_ID: "old" }, "DELIVERYIQ_RUN_ID"), "old");
  assert.equal(envValue({}, "DELIVERYIQ_RUN_ID"), undefined);
  assert.equal(envValue(undefined, "DELIVERYIQ_RUN_ID"), undefined);
  assert.equal(envSource({ ASTERWEAVE_RUN_ID: "old" }, "DELIVERYIQ_RUN_ID"), "ASTERWEAVE_RUN_ID");
  assert.equal(envSource({ DELIVERYIQ_RUN_ID: "n", ASTERWEAVE_RUN_ID: "o" }, "DELIVERYIQ_RUN_ID"), "DELIVERYIQ_RUN_ID");
  assert.equal(envSource({}, "DELIVERYIQ_RUN_ID"), null);
  assert.deepEqual(withLegacyEnvTwins({ DELIVERYIQ_HOOK_ID: "h", OTHER: "x" }), { DELIVERYIQ_HOOK_ID: "h", ASTERWEAVE_HOOK_ID: "h", OTHER: "x" });
});

test("config reads ASTERWEAVE_* variables when the DELIVERYIQ_* one is unset, and the new name wins", () => {
  const root = base();
  const userDir = join(root, "user");
  mkdirSync(userDir);
  const env = { DELIVERYIQ_CONFIG_DIR: userDir, ASTERWEAVE_GITHUB_HOST: "ghe.old.example", ASTERWEAVE_MODEL_STAGE_SUBMIT_PR: "claude-old", ASTERWEAVE_MEMORY_RETRIEVAL_LIMIT: "3", ASTERWEAVE_UI_COLOR: "never" };
  const legacy = resolveConfig({ env });
  assert.deepEqual(legacy.entries["github.host"], { value: "ghe.old.example", origin: "env:ASTERWEAVE_GITHUB_HOST" });
  assert.deepEqual(legacy.entries["model.stages.submit-pr"], { value: "claude-old", origin: "env:ASTERWEAVE_MODEL_STAGE_SUBMIT_PR" });
  assert.deepEqual(legacy.entries["memory.retrievalLimit"], { value: 3, origin: "env:ASTERWEAVE_MEMORY_RETRIEVAL_LIMIT" });
  assert.equal(legacy.entries["ui.color"].value, "never");
  const both = resolveConfig({ env: { ...env, DELIVERYIQ_GITHUB_HOST: "ghe.new.example" } });
  assert.deepEqual(both.entries["github.host"], { value: "ghe.new.example", origin: "env:DELIVERYIQ_GITHUB_HOST" });
  // the view (config show) resolves the same way
  assert.equal(configView(legacy).entries["github.host"].value, "ghe.old.example");
  assert.equal(resolveModelConfig({ env: { ...env, ASTERWEAVE_MODEL: "claude-old", ASTERWEAVE_MODEL_EFFORT: "high" } }).entries["model.default"].value, "claude-old");
});

test("DELIVERYIQ_CONFIG_DIR falls back to ASTERWEAVE_CONFIG_DIR; the new name wins", () => {
  const root = base();
  const oldDir = join(root, "old");
  const newDir = join(root, "new");
  assert.equal(resolveUserDir({ env: { ASTERWEAVE_CONFIG_DIR: oldDir } }), oldDir);
  assert.equal(resolveUserDir({ env: { ASTERWEAVE_CONFIG_DIR: oldDir, DELIVERYIQ_CONFIG_DIR: newDir } }), newDir);
});

test("a legacy run or session marker counts as an agent context", () => {
  assert.equal(agentContextMarker({ ASTERWEAVE_RUN_ID: "r1" }), "ASTERWEAVE_RUN_ID");
  assert.equal(agentContextMarker({ ASTERWEAVE_SESSION_ID: "s1" }), "ASTERWEAVE_SESSION_ID");
  assert.equal(agentContextMarker({ DELIVERYIQ_RUN_ID: "r1", ASTERWEAVE_RUN_ID: "r0" }), "DELIVERYIQ_RUN_ID");
  assert.equal(agentContextMarker({ ASTERWEAVE_RUN_ID: "" }), null);
});

// User directory -------------------------------------------------------------------------------------

/** A fake fs whose only existing directories are `dirs`. */
const fakeFs = (...dirs) => ({ statSync: (dir) => { if (dirs.includes(dir)) return { isDirectory: () => true }; throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); } });

test("the legacy asterweave user directory is used when the deliveryiq one is absent (every platform variant)", () => {
  const cases = [
    { platform: "win32", env: { APPDATA: "C:\\Users\\u\\AppData\\Roaming" }, homedir: () => "C:\\Users\\u", now: "C:\\Users\\u\\AppData\\Roaming\\deliveryiq", old: "C:\\Users\\u\\AppData\\Roaming\\asterweave" },
    { platform: "win32", env: {}, homedir: () => "C:\\Users\\u", now: "C:\\Users\\u\\AppData\\Roaming\\deliveryiq", old: "C:\\Users\\u\\AppData\\Roaming\\asterweave" },
    { platform: "darwin", env: {}, homedir: () => "/Users/u", now: "/Users/u/Library/Application Support/deliveryiq", old: "/Users/u/Library/Application Support/asterweave" },
    { platform: "linux", env: { XDG_CONFIG_HOME: "/xdg" }, homedir: () => "/home/u", now: "/xdg/deliveryiq", old: "/xdg/asterweave" },
    { platform: "linux", env: {}, homedir: () => "/home/u", now: "/home/u/.config/deliveryiq", old: "/home/u/.config/asterweave" },
  ];
  for (const { now, old, ...options } of cases) {
    const where = `${options.platform} ${JSON.stringify(options.env)}`;
    assert.deepEqual(userDirCandidates(options), [now, old], where);
    assert.equal(resolveUserDir({ ...options, fs: fakeFs() }), now, `${where}: neither exists`);
    assert.equal(resolveUserDir({ ...options, fs: fakeFs(old) }), old, `${where}: only the legacy one exists`);
    assert.equal(resolveUserDir({ ...options, fs: fakeFs(now) }), now, `${where}: only the new one exists`);
    assert.equal(resolveUserDir({ ...options, fs: fakeFs(now, old) }), now, `${where}: both exist, the new one wins`);
  }
});

test("a legacy user directory on disk keeps its trust records, pipeline.json, memory and credentials readable in place", () => {
  const home = base();
  const platform = process.platform;
  const options = { env: platform === "win32" ? { APPDATA: join(home, "Roaming") } : platform === "darwin" ? {} : { XDG_CONFIG_HOME: join(home, "xdg") }, homedir: () => home, platform };
  const [now, old] = userDirCandidates(options);
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, "config.json"), json({ github: { host: "ghe.legacy.example" } }));
  assert.equal(resolveUserDir(options), old);
  assert.equal(userFilePath("trust", options), join(old, "trust.json"));
  assert.equal(memoryDir(options), join(old, "memory"));
  assert.equal(resolveConfig({ env: options.env, homedir: options.homedir, platform }).entries["github.host"].value, "ghe.legacy.example");

  // nothing is moved: writing through the CLI goes to the legacy directory, and the new one is not created
  const repo = join(home, "repo");
  put(repo, ".claude/deliveryiq.json", json({ version: 1 }));
  grantTrust(repo, options);
  assert.equal(JSON.parse(readFileSync(join(old, "trust.json"), "utf8"))[repositoryIdentity(repo).key].sha256.length, 64);
  assert.equal(trustStatus(repo, options).trusted, true);
  assert.throws(() => readFileSync(join(now, "trust.json")), { code: "ENOENT" });

  // once the new directory exists it wins (and the legacy one is left alone)
  mkdirSync(now, { recursive: true });
  assert.equal(resolveUserDir(options), now);
  assert.equal(trustStatus(repo, options).trusted, false);
  assert.equal(JSON.parse(readFileSync(join(old, "config.json"), "utf8")).github.host, "ghe.legacy.example");
});

test("a pipeline.json and credentials.json of the legacy directory are read", () => {
  const home = base();
  const legacyDir = join(home, "asterweave-dir");
  mkdirSync(legacyDir, { recursive: true });
  writeFileSync(join(legacyDir, "pipeline.json"), json({ repos: { "o/r": { required: ["ci.yml"] } } }));
  const env = { ASTERWEAVE_CONFIG_DIR: legacyDir };
  assert.equal(pipelineConfigPath({ env }), join(legacyDir, "pipeline.json"));
  assert.deepEqual(readUserPolicy("o/r", { env }).raw, { required: ["ci.yml"] });
});

// Persisted identity ---------------------------------------------------------------------------------

test("a credentials.json written by the Asterweave CLI is read under the deliveryiq plane; the new key wins", () => {
  const root = base();
  const env = { DELIVERYIQ_CONFIG_DIR: root };
  writeFileSync(join(root, "credentials.json"), json({ version: 1, references: { asterweave: { provider: "asterweave", state: "unavailable" }, github: { provider: "github", source: "gh-cli", host: "github.com", account: null, verifiedAt: "2026-01-01T00:00:00.000Z" } } }));
  const refs = readCredentials({ env });
  assert.deepEqual(refs.deliveryiq, { provider: "deliveryiq", state: "unavailable" });
  assert.equal(refs.github.host, "github.com");
  assert.equal(refs.asterweave, undefined);
  assert.deepEqual(normalizeReference("asterweave", { provider: "asterweave", state: "unavailable" }), { provider: "deliveryiq", state: "unavailable" });
  assert.throws(() => normalizeReference("asterweave", { provider: "asterweave", state: "ready" }), /state must be 'unavailable'/);
  writeFileSync(join(root, "credentials.json"), json({ version: 1, references: { asterweave: { provider: "asterweave", state: "ready" }, deliveryiq: { provider: "deliveryiq", state: "unavailable" } } }));
  assert.deepEqual(readCredentials({ env }).deliveryiq, { provider: "deliveryiq", state: "unavailable" });
});

test("a worktree created by the Asterweave CLI (legacy marker file and createdBy) is still recognised as owned", async () => {
  const root = makeClone();
  const userDir = tempDir("aw-user-");
  const opts = { userDir };
  const made = await createWorktree(await planWorktree({ root, name: "alpha", ...opts }), opts);
  const admin = git(made.path, "rev-parse", "--absolute-git-dir").trim();
  // rewrite the marker the way the old CLI left it
  const marker = JSON.parse(readFileSync(join(admin, WORKTREE_MARKER_FILE), "utf8"));
  assert.equal(marker.createdBy, "deliveryiq");
  renameSync(join(admin, WORKTREE_MARKER_FILE), join(admin, LEGACY_WORKTREE_MARKER_FILE));
  writeFileSync(join(admin, LEGACY_WORKTREE_MARKER_FILE), json({ ...marker, createdBy: "asterweave" }));
  const ours = (await listWorktrees(root, opts)).find((entry) => entry.path === made.path);
  assert.equal(ours.deliveryiq, true, "owned");
  assert.equal(ours.name, "alpha");
  // an unknown creator is still refused
  writeFileSync(join(admin, LEGACY_WORKTREE_MARKER_FILE), json({ ...marker, createdBy: "someone-else" }));
  assert.equal((await listWorktrees(root, opts)).find((entry) => entry.path === made.path).deliveryiq, false);
  // the new marker file wins when both exist
  writeFileSync(join(admin, WORKTREE_MARKER_FILE), json(marker));
  assert.equal((await listWorktrees(root, opts)).find((entry) => entry.path === made.path).deliveryiq, true);
});

test("memory sections with the legacy tag are stripped from imported text and neutralised in stored text", () => {
  assert.deepEqual(stripMemorySections("keep <asterweave-memory>drop this</asterweave-memory> and <deliveryiq-memory>this</deliveryiq-memory> too"), { text: "keep  and  too", sections: 2 });
  assert.equal(stripMemorySections("a <asterweave-memory>never closed").text, "a ");
  assert.ok(!/<\s*\/?\s*asterweave-memory/i.test(quoteContent("x </asterweave-memory> <asterweave-memory> y")));
});

test("skills: the asterweave: namespace and the asterweave-skill metadata key still resolve", () => {
  const catalog = { skills: new Map(), aliases: new Map() };
  assert.equal(resolveSkill(catalog, "asterweave:bug-fix")?.via, "namespace");
  assert.equal(resolveSkill(catalog, "deliveryiq:bug-fix")?.via, "namespace");
});

// Repository adapter ---------------------------------------------------------------------------------

function repoFixture() {
  const root = base();
  const repo = join(root, "repo");
  mkdirSync(join(repo, ".claude"), { recursive: true });
  const userDir = join(root, "user");
  mkdirSync(userDir);
  return { root, repo, userDir, env: { DELIVERYIQ_CONFIG_DIR: userDir }, trust: { trustFile: join(userDir, "trust.json") } };
}

test("the legacy adapter is a governing file: hashed, listed, in effect only while the new one is absent", () => {
  const { repo } = repoFixture();
  assert.ok(GOVERNING_FILES.includes(".claude/asterweave.json"));
  assert.deepEqual([...TRUST_FILES], [".claude/deliveryiq.json", ".claude/settings.json", ".claude/settings.local.json", ".mcp.json"]);
  const none = computeTrustHash(repo);
  assert.equal(none.files.length, 4, "a repository without the legacy file is hashed as before");
  put(repo, ".claude/asterweave.json", json({ version: 1 }));
  const one = computeTrustHash(repo);
  assert.notEqual(one.hash, none.hash);
  assert.deepEqual(one.files.at(-1), { file: ".claude/asterweave.json", state: "present" });
  assert.equal(one.adapter.state, "present");
  assert.equal(one.adapter.file, ".claude/asterweave.json");
  assert.equal(adapterRelativePath(repo), ".claude/asterweave.json");
  put(repo, ".claude/asterweave.json", json({ version: 1, provider: { workItems: "github" } }));
  assert.notEqual(computeTrustHash(repo).hash, one.hash, "a byte change in the legacy adapter changes the hash");
  put(repo, ".claude/deliveryiq.json", json({ version: 1 }));
  const both = computeTrustHash(repo);
  assert.equal(both.adapter.file, ".claude/deliveryiq.json", "the new adapter wins");
  assert.equal(adapterRelativePath(repo), ".claude/deliveryiq.json");
  put(repo, ".claude/asterweave.json", json({ version: 1, provider: { workItems: "azure-devops" } }));
  assert.notEqual(computeTrustHash(repo).hash, both.hash, "the legacy file stays inside the trust boundary even when it is not in effect");
});

test("trust grant covers the legacy adapter; changing it afterwards revokes trust", () => {
  const { repo, trust } = repoFixture();
  put(repo, ".claude/asterweave.json", json({ version: 1 }));
  assert.equal(trustStatus(repo, trust).trusted, false);
  grantTrust(repo, trust);
  assert.equal(trustStatus(repo, trust).trusted, true);
  put(repo, ".claude/asterweave.json", json({ version: 1, provider: { workItems: "github" } }));
  const changed = trustStatus(repo, trust);
  assert.equal(changed.trusted, false);
  assert.equal(changed.reason, "CHANGED");
});

test("a trust record granted by the Asterweave CLI still matches the unchanged repository", () => {
  const { repo, trust } = repoFixture();
  const frame = (hash, label, content) => {
    hash.update(`${label}\0`);
    if (content === null) hash.update("MISSING\0");
    else if (typeof content === "string") hash.update(`${content}\0`);
    else {
      hash.update(`${content.length}\0`);
      hash.update(content);
      hash.update("\0");
    }
  };
  const oldHash = () => {
    const hash = createHash("sha256");
    frame(hash, "asterweave-trust-v1", repositoryIdentity(repo).key);
    for (const relative of [".claude/asterweave.json", ".claude/settings.json", ".claude/settings.local.json", ".mcp.json"]) {
      let content = null;
      try {
        content = readFileSync(join(repo, ...relative.split("/")));
      } catch {
        content = null;
      }
      frame(hash, relative, content);
    }
    return hash.digest("hex");
  };
  put(repo, ".claude/asterweave.json", json({ version: 1 }));
  put(repo, ".mcp.json", json({ mcpServers: {} }));
  writeFileSync(trust.trustFile, json({ [repositoryIdentity(repo).key]: { sha256: oldHash(), trustedAt: "2025-01-01T00:00:00.000Z" } }));
  const status = trustStatus(repo, trust);
  assert.equal(status.trusted, true);
  assert.equal(status.trustedAt, "2025-01-01T00:00:00.000Z");
  // any change since is untrusted
  put(repo, ".mcp.json", json({ mcpServers: { x: {} } }));
  assert.equal(trustStatus(repo, trust).trusted, false);
  // and once a DeliveryIQ adapter exists the old record no longer matches
  put(repo, ".mcp.json", json({ mcpServers: {} }));
  assert.equal(trustStatus(repo, trust).trusted, true);
  put(repo, ".claude/deliveryiq.json", json({ version: 1 }));
  assert.equal(trustStatus(repo, trust).trusted, false);
});

test("config reads the legacy adapter (trusted fields only), and the new adapter wins when both exist", () => {
  const { repo, env, trust } = repoFixture();
  put(repo, ".claude/asterweave.json", json({ version: 1, provider: { workItems: "github" }, qualityGates: { required: [{ id: "unit", command: "npm test", source: "package.json" }] } }));
  const untrusted = resolveConfig({ env, repoPath: repo, trust });
  assert.equal(untrusted.repo.hasAdapter, true);
  assert.equal(untrusted.repo.file, join(repo, ".claude", "asterweave.json"));
  assert.equal(untrusted.entries["provider.workItems"].value, "github", "a non-executable field is read");
  assert.deepEqual(untrusted.repo.skipped, ["qualityGates.required"], "executable fields wait for trust, exactly like the new adapter");
  grantTrust(repo, { ...trust, env });
  const trusted = resolveConfig({ env, repoPath: repo, trust });
  assert.equal(trusted.entries["qualityGates.required"].value[0].command, "npm test");
  assert.equal(trusted.entries["provider.workItems"].origin, `repo:${join(repo, ".claude", "asterweave.json")}`);
  put(repo, ".claude/deliveryiq.json", json({ version: 1, provider: { workItems: "azure-devops" } }));
  grantTrust(repo, { ...trust, env });
  const both = resolveConfig({ env, repoPath: repo, trust });
  assert.equal(both.entries["provider.workItems"].value, "azure-devops");
  assert.equal(both.entries["provider.workItems"].origin, `repo:${join(repo, ".claude", "deliveryiq.json")}`);
  assert.deepEqual(both.entries["qualityGates.required"].value, [], "the legacy adapter is not merged in when the new one exists");
});

test("required checks and executable-config findings come from the legacy adapter too", () => {
  const { repo, env, trust } = repoFixture();
  put(repo, ".claude/asterweave.json", json({ version: 1, completion: { requiredChecks: ["ci.yml"] }, qualityGates: { required: [{ id: "unit", command: "npm test", source: "package.json" }] }, hooks: [{ id: "h", event: "run.started", argv: ["node", "-e", "0"] }] }));
  assert.equal(readAdapterChecks(repo, { env, trust }).note, "repository-not-trusted");
  grantTrust(repo, { ...trust, env });
  assert.deepEqual(readAdapterChecks(repo, { env, trust }).checks, ["ci.yml"]);
  const kinds = classifyExecutableConfig(repo).map((finding) => `${finding.kind}:${finding.file}`).sort();
  assert.deepEqual(kinds, ["command:.claude/asterweave.json", "hook:.claude/asterweave.json"]);
});

// The deprecated bin ---------------------------------------------------------------------------------

test("the asterweave bin prints one deprecation line on stderr and otherwise behaves like deliveryiq", () => {
  const root = base();
  const run = (name, args) => spawnSync(process.execPath, [fileURLToPath(new URL(`../bin/${name}.mjs`, import.meta.url)), ...args], {
    encoding: "utf8",
    env: { ...process.env, DELIVERYIQ_CONFIG_DIR: join(root, "user"), NO_COLOR: "1" },
    input: "",
  });
  const old = run("asterweave", ["help"]);
  const current = run("deliveryiq", ["help"]);
  assert.equal(old.status, current.status);
  assert.equal(old.stdout, current.stdout, "same output on stdout");
  assert.equal(old.stderr, "`asterweave` is now `deliveryiq`; this alias will be removed in a future release.\n");
  assert.equal(current.stderr, "");
  const failing = run("asterweave", ["no-such-command"]);
  assert.equal(failing.status, run("deliveryiq", ["no-such-command"]).status);
  assert.equal(failing.stderr.split("is now `deliveryiq`").length - 1, 1, "the notice appears once");
  const manifest = JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8"));
  assert.deepEqual(manifest.bin, { deliveryiq: "bin/deliveryiq.mjs", asterweave: "bin/asterweave.mjs" });
});

// Shell guard ----------------------------------------------------------------------------------------

test("the legacy asterweave command is classified exactly like deliveryiq", () => {
  const root = base();
  const repo = join(root, "repo");
  mkdirSync(join(repo, ".git"), { recursive: true });
  const options = { workspaceRoot: repo, cwd: repo, userDir: join(root, "user"), homedir: () => join(root, "home"), branchOf: () => "feat/x", remotesOf: () => ["origin"] };
  const context = { ...options, mode: "supervised", env: {} };
  const shell = (command) => evaluate({ type: "tool", tool: { name: "shell", input: { command } } }, context);
  const names = (command) => classifyShell(command, options).findings.map((finding) => `${finding.code}:${finding.ruleId}`).sort();
  for (const tail of [
    "mcp add files --scope repo -- node server.js", "mcp remove files --scope global --yes", "plugin install p@m --scope global --yes", "plugin enable p@m --scope repo",
    "run approve r_1", "mcp test files --approve abc123", "mcp list", "plugin list", "doctor",
  ]) {
    assert.deepEqual(names(`asterweave ${tail}`), names(`deliveryiq ${tail}`), tail);
    assert.equal(shell(`asterweave ${tail}`).decision, shell(`deliveryiq ${tail}`).decision, tail);
  }
  for (const command of ["asterweave mcp add x --scope repo", "asterweave.exe plugin install p@m", "node packages/cli/bin/asterweave.mjs mcp add x --scope global -- node", "npx asterweave mcp remove x", "bash -c 'asterweave mcp add x'", "echo add | xargs asterweave mcp", "ASTERWEAVE_X=1 asterweave mcp add x"]) {
    const decision = shell(command);
    assert.equal(decision.decision, "deny", command);
    assert.equal(decision.reason, "APPROVAL_SELF_GRANT", command);
    assert.ok(classifyShell(command, options).findings.some((finding) => finding.ruleId === "config-mutation"), command);
  }
  assert.equal(shell("asterweave run approve r_1").reason, "APPROVAL_SELF_GRANT");
});

test("the legacy adapter file and the legacy user directory are protected from shell writes", () => {
  const root = base();
  const repo = join(root, "repo");
  const home = join(root, "home");
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(home);
  const options = { workspaceRoot: repo, cwd: repo, env: {}, homedir: () => home, branchOf: () => "feat/x", remotesOf: () => ["origin"] };
  const reasons = (command, extra = {}) => classifyShell(command, { ...options, ...extra }).findings.map((finding) => finding.ruleId);
  assert.ok(reasons("echo {} > .claude/deliveryiq.json", { userDir: join(root, "user") }).includes("protected-path"));
  assert.ok(reasons("echo {} > .claude/asterweave.json", { userDir: join(root, "user") }).includes("protected-path"));
  // whichever default user directory is in use, both of them are off limits (creating the new one would switch the CLI to it)
  const [now, old] = userDirCandidates({ env: {}, homedir: () => home });
  for (const dir of [now, old]) assert.ok(reasons(`echo {} > ${JSON.stringify(join(dir, "trust.json"))}`, { userDir: join(root, "elsewhere") }).includes("userdir-access"), dir);
  // legacy variables cannot be smuggled into a command's environment
  assert.ok(reasons("ASTERWEAVE_CONFIG_DIR=/tmp/x node script.mjs", { userDir: join(root, "user") }).length > 0);
});
