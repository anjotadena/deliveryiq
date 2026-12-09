import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { applyInstall, applyRemove, countOwned, loadTemplate, run } from "../scripts/install-hooks.mjs";
import { run as runScript } from "./task-fixture.mjs";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function workspace(settings) {
  const root = mkdtempSync(join(tmpdir(), "deliveryiq-install-"));
  const file = join(root, ".claude", "settings.local.json");
  mkdirSync(dirname(file), { recursive: true });
  if (settings !== undefined) writeFileSync(file, typeof settings === "string" ? settings : `${JSON.stringify(settings, null, 2)}\n`);
  return { root, file, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const custom = {
  permissions: { allow: ["Bash(npm test)"], deny: ["Read(./.env)"] },
  env: { TEAM_FLAG: "1" },
  model: "sonnet",
  hooks: {
    PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "node ./team-audit.mjs" }] }],
    Stop: [{ hooks: [{ type: "command", command: "node ./notify.mjs" }] }],
  },
};

test("the shipped hooks.json has no duplicate commands and every script exists", () => {
  const template = loadTemplate(pluginRoot);
  const seen = new Set();
  for (const [event, groups] of Object.entries(template)) {
    for (const group of groups) {
      for (const hook of group.hooks) {
        const key = `${event}|${group.matcher ?? ""}|${hook.command}`;
        assert.ok(!seen.has(key), `duplicate hook ${key}`);
        seen.add(key);
        const script = hook.command.match(/scripts\/([\w.-]+)"/)?.[1];
        assert.ok(existsSync(join(pluginRoot, "scripts", script)), `${script} exists`);
        assert.ok(Number.isInteger(hook.timeout) && hook.timeout <= 30, `${script} has a bounded timeout`);
      }
    }
  }
  assert.ok(Object.keys(template).includes("PreCompact") && Object.keys(template).includes("SessionStart"));
});

test("install adds DeliveryIQ hooks and preserves every custom setting and hook", () => {
  const ws = workspace(custom);
  try {
    const result = run("install", { settingsFile: ws.file, pluginRoot });
    assert.equal(result.changed, true);
    assert.equal(result.ownedHooks, 9);
    const settings = JSON.parse(readFileSync(ws.file, "utf8"));
    assert.deepEqual(settings.permissions, custom.permissions);
    assert.deepEqual(settings.env, custom.env);
    assert.equal(settings.model, "sonnet");
    assert.ok(JSON.stringify(settings.hooks.PreToolUse).includes("team-audit.mjs"));
    assert.ok(JSON.stringify(settings.hooks.Stop).includes("notify.mjs"));
    assert.ok(!JSON.stringify(settings).includes("${CLAUDE_PLUGIN_ROOT}"), "the plugin root is resolved to a real path");
    assert.equal(readFileSync(`${ws.file}.deliveryiq-backup`, "utf8"), `${JSON.stringify(custom, null, 2)}\n`, "the original is backed up for rollback");
  } finally {
    ws.cleanup();
  }
});

test("repeated installation is a no-op: same bytes, no duplicate hooks", () => {
  const ws = workspace(custom);
  try {
    run("install", { settingsFile: ws.file, pluginRoot });
    const first = readFileSync(ws.file, "utf8");
    for (let index = 0; index < 3; index += 1) {
      const again = run("install", { settingsFile: ws.file, pluginRoot });
      assert.equal(again.changed, false);
      assert.equal(again.ownedHooks, 9);
    }
    assert.equal(readFileSync(ws.file, "utf8"), first);
  } finally {
    ws.cleanup();
  }
});

test("an update replaces an older DeliveryIQ entry in place instead of adding a second one", () => {
  const stale = {
    hooks: {
      PreToolUse: [{ matcher: "Bash|PowerShell", hooks: [{ type: "command", command: 'node "/old/cache/deliveryiq/0.5.0/scripts/hook-guard.mjs"', timeout: 10 }] }],
    },
  };
  const ws = workspace(stale);
  try {
    run("install", { settingsFile: ws.file, pluginRoot });
    const settings = JSON.parse(readFileSync(ws.file, "utf8"));
    const guards = JSON.stringify(settings.hooks.PreToolUse).match(/hook-guard\.mjs/g);
    assert.equal(guards.length, 1);
    assert.ok(!JSON.stringify(settings).includes("/old/cache/"));
    assert.equal(countOwned(settings), 9);
  } finally {
    ws.cleanup();
  }
});

test("remove rolls back only DeliveryIQ's entries", () => {
  const ws = workspace(custom);
  try {
    run("install", { settingsFile: ws.file, pluginRoot });
    const removed = run("remove", { settingsFile: ws.file });
    assert.equal(removed.ownedHooks, 0);
    assert.deepEqual(JSON.parse(readFileSync(ws.file, "utf8")), custom);
    assert.deepEqual(applyRemove(applyInstall({}, loadTemplate(pluginRoot))), {});
  } finally {
    ws.cleanup();
  }
});

test("a missing settings file is created; an unreadable one is refused and left untouched; dry-run writes nothing", () => {
  const fresh = workspace();
  try {
    assert.equal(run("install", { settingsFile: fresh.file, pluginRoot, dryRun: true }).changed, true);
    assert.equal(existsSync(fresh.file), false);
    run("install", { settingsFile: fresh.file, pluginRoot });
    assert.equal(existsSync(fresh.file), true);
  } finally {
    fresh.cleanup();
  }
  const broken = workspace("{ not json");
  try {
    assert.throws(() => run("install", { settingsFile: broken.file, pluginRoot }));
    assert.equal(readFileSync(broken.file, "utf8"), "{ not json");
    const cli = runScript(broken.root, "install-hooks.mjs", ["install", "--settings", broken.file]);
    assert.equal(cli.status, 1);
  } finally {
    broken.cleanup();
  }
});
