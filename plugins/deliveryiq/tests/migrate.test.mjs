import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { apply, plan, rollback, status } from "../scripts/migrate.mjs";
import { resolveRoute, verifyScaffold } from "../scripts/scaffold-repo.mjs";
import { gitRepo, put } from "./config-fixture.mjs";

const sha = (text) => createHash("sha256").update(text).digest("hex");

function snapshot(root) {
  const files = new Map();
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const full = join(directory, entry.name);
      if (entry.isDirectory()) visit(full);
      else files.set(relative(root, full).replace(/\\/g, "/"), sha(readFileSync(full)));
    }
  };
  visit(root);
  return files;
}

// A repository as the Asterweave plugin left it: legacy adapter, state directory and managed artifacts.
function legacyRepo({ activeState = false, editedSkill = false } = {}) {
  const skillBody = "---\nname: payments-domain\ndescription: Payments domain rules.\n---\n\nRun /asterweave:verify after changes; state lives in .claude/asterweave/.\n";
  const agentBody = "---\nname: payments-implementer\ndescription: Implements payment changes.\ntools: Read, Edit, Write, Bash\n---\n\nDelegate review to asterweave:security-reviewer.\n";
  const { root, git } = gitRepo("legacy", {
    ".claude/asterweave.json": { version: 1, routing: { implement: { agent: "payments-implementer", skills: ["payments-domain"] } } },
    ".claude/skills/payments-domain/SKILL.md": skillBody,
    ".claude/agents/payments-implementer.md": agentBody,
    ".claude/asterweave/state.json": { status: activeState ? "active" : "delivered", goal: "g" },
    ".claude/asterweave/events.jsonl": '{"type":"a"}\n{"type":"b"}\n',
    "CLAUDE.md": "Use /asterweave:deliver for delivery.\n",
    ".github/workflows/ci.yml": "name: ci\njobs: {}\n# uses plugin asterweave@at-digital-labs\n",
  }, { ignoreState: false });
  put(root, ".gitignore", "node_modules/\n.claude/asterweave/\n");
  const crlfSkill = editedSkill ? `${skillBody}\nLocal note by the team.\n` : skillBody;
  put(root, ".claude/skills/payments-domain/SKILL.md", crlfSkill);
  put(root, ".claude/asterweave-scaffold.json", {
    schemaVersion: 1,
    pluginVersion: "0.6.2",
    artifacts: [
      { path: ".claude/skills/payments-domain/SKILL.md", sha256: sha(skillBody) },
      { path: ".claude/agents/payments-implementer.md", sha256: sha(agentBody) },
    ],
  });
  return { root, git };
}

test("a plan lists moves and rewrites of DeliveryIQ-generated files, and only reports user-owned files", () => {
  const { root } = legacyRepo();
  const before = snapshot(root);
  const result = plan(root);
  assert.deepEqual(snapshot(root), before, "plan writes nothing");
  const moves = result.operations.filter((op) => op.type === "move").map((op) => op.from).sort();
  assert.deepEqual(moves, [".claude/asterweave", ".claude/asterweave-scaffold.json", ".claude/asterweave.json"]);
  assert.deepEqual(result.operations.filter((op) => op.type === "rewrite").map((op) => op.path).sort(), [".claude/agents/payments-implementer.md", ".claude/skills/payments-domain/SKILL.md"]);
  const manual = result.manual.map((entry) => entry.path).sort();
  assert.deepEqual(manual, [".github/workflows/ci.yml", "CLAUDE.md"]);
});

test("apply migrates, keeps the repository valid, preserves history byte for byte, and repeating it changes nothing", () => {
  const { root } = legacyRepo();
  const events = readFileSync(join(root, ".claude/asterweave/events.jsonl"), "utf8");
  const result = apply(root);
  assert.ok(result.applied.length >= 5);
  for (const gone of [".claude/asterweave", ".claude/asterweave.json", ".claude/asterweave-scaffold.json"]) assert.equal(existsSync(join(root, gone)), false, gone);
  assert.equal(readFileSync(join(root, ".claude/deliveryiq/events.jsonl"), "utf8"), events);

  const skill = readFileSync(join(root, ".claude/skills/payments-domain/SKILL.md"), "utf8");
  assert.match(skill, /\/deliveryiq:verify/);
  assert.match(skill, /\.claude\/deliveryiq\//);
  assert.doesNotMatch(skill, /asterweave/);
  assert.match(readFileSync(join(root, ".gitignore"), "utf8"), /\.claude\/deliveryiq\//);
  assert.match(readFileSync(join(root, ".gitignore"), "utf8"), /\.claude\/asterweave\//, "the old ignore line is kept");

  // Managed-artifact hashes follow the rewrite, so the scaffold still verifies and routing still resolves.
  const verification = verifyScaffold(root);
  assert.deepEqual(verification.errors, []);
  assert.equal(resolveRoute("implement", root).route.agent, "payments-implementer");

  const snap = snapshot(root);
  const again = apply(root);
  assert.equal(again.alreadyMigrated, true);
  const { ...stable } = snapshot(root);
  assert.deepEqual([...snapshot(root)].filter(([path]) => !path.includes("migration/")), [...snap].filter(([path]) => !path.includes("migration/")));
  assert.ok(stable);
});

test("user-edited generated files are never rewritten, only reported", () => {
  const { root } = legacyRepo({ editedSkill: true });
  const edited = readFileSync(join(root, ".claude/skills/payments-domain/SKILL.md"), "utf8");
  const result = apply(root);
  assert.equal(readFileSync(join(root, ".claude/skills/payments-domain/SKILL.md"), "utf8"), edited);
  assert.ok(result.manual.some((entry) => entry.path === ".claude/skills/payments-domain/SKILL.md" && /edited since/.test(entry.why)));
});

test("an unfinished delivery blocks the state move unless the user opts in, and CRLF files stay CRLF", () => {
  const { root } = legacyRepo({ activeState: true });
  assert.throws(() => apply(root), /unfinished delivery/);
  assert.equal(existsSync(join(root, ".claude/asterweave/state.json")), true, "nothing was touched");

  const crlf = "---\r\nname: crlf-skill\r\ndescription: Uses asterweave:verify.\r\n---\r\n\r\nbody\r\n";
  put(root, ".claude/skills/crlf-skill/SKILL.md", crlf);
  const manifest = JSON.parse(readFileSync(join(root, ".claude/asterweave-scaffold.json"), "utf8"));
  manifest.artifacts.push({ path: ".claude/skills/crlf-skill/SKILL.md", sha256: sha(crlf) });
  put(root, ".claude/asterweave-scaffold.json", manifest);
  apply(root, { includeActive: true });
  const rewritten = readFileSync(join(root, ".claude/skills/crlf-skill/SKILL.md"), "utf8");
  assert.match(rewritten, /deliveryiq:verify/);
  assert.equal(rewritten.split("\n").every((line, index, all) => index === all.length - 1 || line.endsWith("\r")), true);
});

test("rollback restores every file exactly, and refuses to clobber later edits without --force", () => {
  const { root } = legacyRepo();
  const before = snapshot(root);
  apply(root);
  const result = rollback(root);
  assert.ok(result.restored.length > 0);
  assert.deepEqual(snapshot(root), before);

  apply(root);
  put(root, ".claude/skills/payments-domain/SKILL.md", `${readFileSync(join(root, ".claude/skills/payments-domain/SKILL.md"), "utf8")}\nedited after migration\n`);
  assert.throws(() => rollback(root), /edited after migration/);
  assert.equal(existsSync(join(root, ".claude/deliveryiq/migration/record.json")), true, "the record survives a refused rollback");
  rollback(root, { force: true });
  assert.equal(existsSync(join(root, ".claude/asterweave.json")), true);
});

test("a repository that already has both layouts is blocked, not merged", () => {
  const { root } = legacyRepo();
  put(root, ".claude/deliveryiq.json", { version: 1 });
  const result = plan(root);
  assert.ok(result.blocked.some((message) => /repository adapter/.test(message)));
  assert.throws(() => apply(root), /Cannot migrate/);
});

test("before migrating, the legacy layout is used in place so nothing breaks", () => {
  const { root } = legacyRepo();
  assert.equal(resolveRoute("implement", root).route.agent, "payments-implementer");
  assert.deepEqual(verifyScaffold(root).errors, []);
  const state = status(root);
  assert.deepEqual(state.legacyPresent.sort(), [".claude/asterweave", ".claude/asterweave-scaffold.json", ".claude/asterweave.json"]);
  assert.ok(statSync(root).isDirectory());
});

test("a repository that was never on Asterweave has nothing to migrate", () => {
  const { root } = gitRepo("fresh", { "README.md": "x\n" });
  assert.equal(plan(root).nothingToDo, true);
  assert.equal(apply(root).alreadyMigrated, true);
});
