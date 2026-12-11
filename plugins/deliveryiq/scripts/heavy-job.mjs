#!/usr/bin/env node

// Runs one heavy command (build, test suite, migration check, final gate) under the machine-wide heavy-job
// lock, so repository scripts and hooks share the same coordination as `verification-registry.mjs run`.
//
//   heavy-job.mjs run [--label <text>] [--wait <seconds>] -- <command> [args...]
//   heavy-job.mjs status
//
// The command is started directly (no shell string). Exit code: the command's own, 75 when the lock stayed
// busy for the whole bounded wait (nothing was run), 2 for a usage error.

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { acquireHeavySlot, childEnv, heavySettings, lockStatus, slotCount } from "./lib/heavy-lock.mjs";
import { findRoot, loadConfig } from "./lib/task-store.mjs";
import { resolveExecutable } from "./verification-registry.mjs";

export const BUSY_EXIT = 75;

export function runCli(argv = process.argv.slice(2), cwd = process.cwd(), env = process.env) {
  const [command, ...rest] = argv;
  const root = findRoot(cwd);
  const settings = heavySettings(loadConfig(root), env);
  if (command === "status") {
    console.log(JSON.stringify({ ...lockStatus(env), slots: slotCount(settings), enabled: settings.enabled }, null, 2));
    return 0;
  }
  if (command !== "run") {
    console.error("Usage:\n  heavy-job.mjs run [--label <text>] [--wait <seconds>] -- <command> [args...]\n  heavy-job.mjs status");
    return 2;
  }
  const separator = rest.indexOf("--");
  if (separator < 0 || separator === rest.length - 1) {
    console.error("heavy-job.mjs run needs `--` followed by the command to run.");
    return 2;
  }
  const options = {};
  for (let index = 0; index < separator; index += 1) {
    if (rest[index] === "--label") options.label = rest[(index += 1)];
    else if (rest[index] === "--wait") options.wait = Number(rest[(index += 1)]);
  }
  const [tool, ...args] = rest.slice(separator + 1);
  const executable = resolveExecutable(tool, env, cwd) ?? tool;
  const viaShell = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(executable);
  // cmd.exe re-parses its command line: refuse arguments it would expand or split differently.
  if (viaShell && args.some((arg) => /[%!\s"&|<>^]/.test(arg))) {
    console.error("heavy-job.mjs: a .cmd/.bat tool cannot take arguments containing spaces or cmd.exe metacharacters; wrap it in a script.");
    return 2;
  }
  const waitSeconds = Number.isFinite(options.wait) && options.wait >= 0 ? options.wait : settings.waitSeconds;
  const lease = acquireHeavySlot({ label: options.label ?? [tool, ...args].join(" "), root, settings, env, waitSeconds });
  if (!lease.acquired) {
    const holders = lease.holders.map((holder) => `${holder.label} (pid ${holder.pid}, since ${holder.acquiredAt})`).join("; ");
    console.error(`DeliveryIQ heavy-job lock stayed busy for ${waitSeconds}s; nothing was run. Holding: ${holders || "unknown"}.`);
    return BUSY_EXIT;
  }
  try {
    const result = spawnSync(viaShell ? `"${executable}"` : executable, args, { cwd, stdio: "inherit", env: childEnv(lease, env), shell: viaShell, windowsHide: true });
    if (result.error) {
      console.error(`DeliveryIQ heavy-job: could not start ${tool} (${result.error.code ?? result.error.message}).`);
      return 127;
    }
    return result.status ?? 1;
  } finally {
    lease.release();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = runCli();
  } catch (error) {
    console.error(`DeliveryIQ heavy-job error: ${error.message}`);
    process.exitCode = 2;
  }
}
