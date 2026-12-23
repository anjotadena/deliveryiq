// Shared helpers for the task-contract, verification, hook and checkpoint suites. Not a test file.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { NODE_CONTRACTS, NODE_ORDER, addEvidence, approve, completeNode, enterNode } from "../scripts/graph-state.mjs";

export const scripts = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts");

// Checks take the machine-wide heavy-job lock. Each test process gets its own lock directory so parallel test
// files never wait on each other, or on a real delivery running on the same machine.
process.env.DELIVERYIQ_HEAVY_LOCK_DIR ??= mkdtempSync(join(tmpdir(), "deliveryiq-lock-test-"));

// Child processes must find the same `node` that runs the tests, wherever it is installed.
// The suite tests the documented default permission mode, whatever the developer's shell sets.
delete process.env.DELIVERYIQ_PERMISSION_MODE;
delete process.env.ASTERWEAVE_PERMISSION_MODE;
// The suite tests the guards switched on, whatever the developer's settings switch off.
for (const prefix of ["DELIVERYIQ", "ASTERWEAVE"]) for (const name of ["DISABLE_DESTRUCTIVE_GUARD", "DISABLE_OWNERSHIP_GUARD"]) delete process.env[`${prefix}_${name}`];
export const env = { ...process.env, PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}` };

/** Run `fn` with DELIVERYIQ_PERMISSION_MODE set, in this process and in the scripts `run` spawns. */
export async function withMode(mode, fn) {
  process.env.DELIVERYIQ_PERMISSION_MODE = mode;
  env.DELIVERYIQ_PERMISSION_MODE = mode;
  try {
    return await fn();
  } finally {
    delete process.env.DELIVERYIQ_PERMISSION_MODE;
    delete env.DELIVERYIQ_PERMISSION_MODE;
  }
}

const gitEnv = { ...env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test" };

export function git(root, ...args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8", env: gitEnv });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

// A throwaway Git repository with one committed project whose only "test suite" is check.mjs, which passes
// when value.txt contains "ok". Changing value.txt is how tests change code and invalidate evidence.
export function makeRepo({ value = "bad", extra = {}, config = null, ignoreState = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "deliveryiq-task-"));
  git(root, "init", "-q");
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "value.txt"), value);
  writeFileSync(join(root, "check.mjs"), "import { readFileSync } from 'node:fs';\nconst v = readFileSync('value.txt', 'utf8').trim();\nif (v !== 'ok') { console.error(`FAIL expected ok got ${v}`); process.exit(1); }\nconsole.log('PASS value ok');\n");
  writeFileSync(join(root, "src", "app.mjs"), "export const app = 1;\n");
  if (ignoreState) writeFileSync(join(root, ".gitignore"), ".claude/deliveryiq/\n");
  for (const [path, content] of Object.entries(extra)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  if (config) {
    mkdirSync(join(root, ".claude"), { recursive: true });
    writeFileSync(join(root, ".claude", "deliveryiq.json"), `${JSON.stringify(config, null, 2)}\n`);
  }
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "initial");
  return root;
}

export const cleanup = (root) => rmSync(root, { recursive: true, force: true });

export function run(root, script, args = [], input = undefined) {
  const result = spawnSync(process.execPath, [join(scripts, script), ...args], { cwd: root, encoding: "utf8", env, input });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, json: (() => { try { return JSON.parse(result.stdout); } catch { return null; } })() };
}

export const edit = (root, file, content) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), content);
};

// Walks the delivery graph up to (not including) `target`, recording the evidence each node requires.
export function advanceTo(root, target) {
  for (const node of NODE_ORDER) {
    if (node === target) return;
    if (node === "approve") {
      approve({ by: "user", summary: "approved" }, root);
      continue;
    }
    enterNode(node, root);
    for (const kind of NODE_CONTRACTS[node].evidence) addEvidence(node, { kind, summary: `${node}: ${kind}`, result: "pass" }, root);
    completeNode(node, "pass", {}, root);
  }
}
