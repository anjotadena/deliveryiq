import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { validatePlugin } from "../scripts/validate-plugin.mjs";

const pluginRoot = resolve(import.meta.dirname, "..");
// Contribution skills with versioned metadata. implement, test, review and submit-pr absorbed feature-implement, test-verify,
// pr-review and pr-prepare (0.11.0); the old names remain aliases.
const EIGHT = ["contribute", "repo-audit", "issue-triage", "bug-fix", "implement", "test", "review", "submit-pr"];
const MERGED = { "feature-implement": "implement", "test-verify": "test", "pr-review": "review", "pr-prepare": "submit-pr" };

test("the eight contribution skills carry versioned metadata and validate", () => {
  assert.equal(validatePlugin(pluginRoot).valid, true);
  for (const id of EIGHT) {
    const text = readFileSync(join(pluginRoot, "skills", id, "SKILL.md"), "utf8");
    assert.match(text, /^deliveryiq-skill: 1$/m, id);
    assert.ok(text.split("\n").length < 60, `${id} stays concise`);
  }
});

test("merged skills are gone as commands and kept as aliases of the skill that absorbed them", () => {
  const meta = (id) => readFileSync(join(pluginRoot, "skills", id, "SKILL.md"), "utf8");
  for (const [old, survivor] of Object.entries({ ...MERGED, audit: "sync" })) {
    assert.equal(existsSync(join(pluginRoot, "skills", old)), false, `${old} was merged into ${survivor}`);
    const aliases = meta(survivor).match(/^aliases:(.*)$/m)?.[1].split(",").map((a) => a.trim()) ?? [];
    assert.ok(aliases.includes(old), `${survivor} keeps ${old} as an alias`);
  }
  // Publishing stays user-invoked: --prepare must never let the model reach a push on its own.
  assert.match(meta("submit-pr"), /^disable-model-invocation: true\r?$/m);
  assert.match(meta("submit-pr"), /--prepare/);
  assert.match(meta("sync"), /--report/);
});

test("the validator rejects bad extended metadata and leaves legacy skills alone", () => {
  const root = mkdtempSync(join(tmpdir(), "aw-plugin-"));
  try {
    cpSync(pluginRoot, root, { recursive: true });
    const file = join(root, "skills", "bug-fix", "SKILL.md");
    const original = readFileSync(file, "utf8");
    writeFileSync(file, original.replace("follow-ups: test, review, submit-pr", "follow-ups: no-such-skill").replace("aliases: fix-bug, bugfix, fix-issue", "aliases: pr-review"));
    const result = validatePlugin(root);
    assert.equal(result.valid, false);
    assert.ok(result.errors.some((e) => /follow-up no-such-skill is not a skill/.test(e)));
    assert.ok(result.errors.some((e) => /alias pr-review already belongs/.test(e)));
    writeFileSync(file, original.replace("deliveryiq-skill: 1", "deliveryiq-skill: 7"));
    assert.ok(validatePlugin(root).errors.some((e) => /unsupported deliveryiq-skill version 7/.test(e)));
    writeFileSync(file, original.replace(/^outputs:.*\r?\n/m, "")); // \r?: a Windows checkout has CRLF, and `.` never matches \r
    assert.ok(validatePlugin(root).errors.some((e) => /missing outputs/.test(e)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the validator run directly, with no root argument, finds its own plugin from any working directory", () => {
  // Regression: the default root came from URL.pathname, which is `/C:/...` on Windows and resolved to `C:\\C:\\...`.
  const script = join(pluginRoot, "scripts", "validate-plugin.mjs");
  for (const [cwd, arg] of [[tmpdir(), script], [pluginRoot, relative(pluginRoot, script)]]) {
    const out = JSON.parse(execFileSync(process.execPath, [arg], { cwd, encoding: "utf8" }));
    assert.equal(out.valid, true, `${cwd} ${arg}`);
    assert.ok(out.counts.skills > 0);
  }
});
