import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { auditConfig } from "../scripts/lib/config-audit.mjs";
import { inventoryConfig } from "../scripts/lib/config-inventory.mjs";
import { resolveCapability } from "../scripts/lib/capabilities.mjs";
import { authorize, classifyTarget, effectiveAuthority, readGrant, writeGrant } from "../scripts/lib/ownership.mjs";
import { adapterFile, envVar, legacyLayout, stateDir } from "../scripts/lib/paths.mjs";
import { agent, fakeToken, gitRepo, put, skill, tmp } from "./config-fixture.mjs";

const inventory = (root, home = tmp("home")) => inventoryConfig(root, { home, managed: null });
const audit = (root, adapter = null, home) => auditConfig(inventory(root, home), { adapter });
const kinds = (report) => report.conflicts.map((conflict) => conflict.kind);

// ---------------------------------------------------------------------------------------------
// Repository compatibility

test("a repository with no .claude directory is understood and served by DeliveryIQ's own providers", () => {
  const root = tmp("bare");
  put(root, "package.json", { name: "bare", scripts: { test: "node --test" } });
  const report = audit(root);
  assert.deepEqual(report.conflicts, []);
  assert.equal(report.classifications.length, 0);
  const result = resolveCapability(inventory(root), "implementation");
  assert.equal(result.resolution, "plugin");
  assert.equal(result.chosen.invokeAs, "deliveryiq:implementer");
});

test("an existing suitable project agent is reused instead of DeliveryIQ's, and found by what it does, not its file name", () => {
  const root = tmp("mature");
  put(root, ".claude/agents/quality-gatekeeper.md", agent("quality-gatekeeper", "Reviews diffs for correctness and maintainability before merge.", { tools: "Read, Grep, Glob" }));
  // The name promises security review, the description says otherwise: it must not be picked.
  put(root, ".claude/agents/security-reviewer.md", agent("security-reviewer", "Writes marketing copy for the product launch.", { tools: "Read" }));
  const inv = inventory(root);
  const review = resolveCapability(inv, "code-review");
  assert.equal(review.resolution, "project");
  assert.equal(review.chosen.name, "quality-gatekeeper");
  const security = resolveCapability(inv, "security-review");
  assert.equal(security.resolution, "plugin", "a misleading project agent name must not win");
  assert.equal(security.chosen.name, "security-reviewer");
  assert.equal(security.chosen.scope, "plugin:deliveryiq");
});

test("an explicitly configured provider outranks discovery, and a missing one is reported then ignored", () => {
  const root = tmp("configured");
  put(root, ".claude/agents/acme-builder.md", agent("acme-builder", "Builds features for the Acme codebase.", { tools: "Read, Edit, Write, Bash" }));
  const inv = inventory(root);
  const configured = resolveCapability(inv, "implementation", { adapter: { capabilities: { implementation: { agent: "acme-builder", skills: ["acme-style"] } } } });
  assert.equal(configured.resolution, "configured");
  assert.equal(configured.chosen.name, "acme-builder");
  const missing = resolveCapability(inv, "implementation", { adapter: { capabilities: { implementation: { agent: "ghost" } } } });
  assert.notEqual(missing.resolution, "configured");
  assert.match(missing.warnings[0], /ghost/);
});

test("a provider that cannot do the work is reported, not chosen: read-only tools for a writing capability, user-only skills for delegation", () => {
  const root = tmp("incapable");
  put(root, ".claude/agents/feature-builder.md", agent("feature-builder", "Implements new features.", { tools: "Read, Grep" }));
  put(root, ".claude/skills/ship-feature/SKILL.md", skill("ship-feature", "Implement and ship a feature end to end.", { extra: "disable-model-invocation: true\n" }));
  const result = resolveCapability(inventory(root), "implementation");
  assert.equal(result.resolution, "plugin");
  const blocked = [...result.alternatives, result.chosen].filter((entry) => entry.scope === "project");
  assert.equal(blocked.length, 0, "unusable project providers are not offered as usable");
  const direct = resolveCapability(inventory(root), "implementation", { delegate: true });
  assert.ok(direct.chosen.scope === "plugin:deliveryiq");
});

test("no provider and no recurrence means a temporary consultation; recurrence justifies provisioning", () => {
  const inv = inventory(tmp("gap"));
  const once = resolveCapability(inv, "business-validation", { recurrence: 1 });
  assert.equal(once.resolution, "consult");
  assert.equal(once.chosen, null);
  const recurring = resolveCapability(inv, "business-validation", { recurrence: 3 });
  assert.equal(recurring.resolution, "provision");
});

test("invalid definitions are BLOCKED and unreachable shadowed agents are flagged using the documented priority", () => {
  const root = tmp("invalid");
  const home = tmp("home");
  put(root, ".claude/agents/no-description.md", "---\nname: no-description\n---\nbody\n");
  put(root, ".claude/agents/helper.md", agent("helper", "Helps with repository chores and housekeeping.", { tools: "Read" }));
  put(home, ".claude/agents/helper.md", agent("helper", "Personal helper for chores.", { tools: "Read" }));
  const report = audit(root, null, home);
  assert.equal(report.classifications.find((entry) => entry.name === "no-description").classification, "BLOCKED");
  const shadow = report.conflicts.find((conflict) => conflict.kind === "shadowed-provider");
  assert.ok(shadow, "same-name agents across scopes are a real runtime conflict");
  assert.match(shadow.detail, /bare name reaches/);
  assert.equal(shadow.requiresAuthorization, true);
  assert.match(shadow.items[0], /^\.claude\/agents\/helper\.md$/, "the project definition wins over the user one");
});

// ---------------------------------------------------------------------------------------------
// Conflicts that are real at runtime

test("a second full-delivery orchestrator is detected and DeliveryIQ stays the single coordinator by default", () => {
  const root = tmp("orchestrator");
  put(root, ".claude/agents/delivery-captain.md", agent("delivery-captain", "Orchestrates end-to-end delivery: implement, test, review and open the pull request.", { body: "Plan, implement, test, review and submit the pull request." }));
  const report = audit(root);
  const conflict = report.conflicts.find((entry) => entry.kind === "multiple-orchestrators");
  assert.ok(conflict);
  assert.equal(conflict.severity, "high");
  assert.match(conflict.resolution, /single coordinator/);
  const delegated = auditConfig(inventory(root), { adapter: { integration: { orchestrator: "project:delivery-captain" } } }).conflicts.find((entry) => entry.kind === "multiple-orchestrators");
  assert.match(delegated.resolution, /project:delivery-captain/);
});

test("a hook that DeliveryIQ also runs is a real duplicate; identical settings hooks are only informational because Claude Code runs them once", () => {
  const root = tmp("hooks");
  const guard = { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: 'node "plugins/x/scripts/hook-guard.mjs"' }] }] } };
  const other = { hooks: { PostToolUse: [{ matcher: "Edit", hooks: [{ type: "command", command: "node scripts/format.mjs" }] }] } };
  put(root, ".claude/settings.json", { hooks: { ...guard.hooks, ...other.hooks } });
  put(root, ".claude/settings.local.json", other);
  const report = audit(root);
  const duplicate = report.conflicts.find((entry) => entry.kind === "duplicate-hook-plugin");
  assert.ok(duplicate, "plugin hooks are not de-duplicated against settings");
  assert.equal(duplicate.severity, "high");
  const same = report.conflicts.find((entry) => entry.kind === "duplicate-hook-settings");
  assert.equal(same.severity, "info");
});

test("permission problems: a deny kills an allow, bypass mode and blanket allows are flagged", () => {
  const root = tmp("permissions");
  put(root, ".claude/settings.json", { permissions: { allow: ["Bash(npm test)", "Bash"], defaultMode: "bypassPermissions" } });
  put(root, ".claude/settings.local.json", { permissions: { deny: ["Bash(npm test)"] } });
  const found = kinds(audit(root));
  for (const kind of ["dead-allow", "broad-allow", "permission-bypass"]) assert.ok(found.includes(kind), kind);
});

test("the same full-suite mandate in several files is repeated validation; opposing mandates are a contradiction", () => {
  const root = tmp("testing-policy");
  put(root, "CLAUDE.md", "# Rules\nAlways run the full test suite before every commit.\n");
  put(root, ".claude/rules/testing.md", "Before each push you must run the entire test suite.\n");
  assert.ok(kinds(audit(root)).includes("repeated-validation"));

  const opposed = tmp("testing-contradiction");
  put(opposed, "CLAUDE.md", "Always run the full test suite before every commit.\n");
  put(opposed, ".claude/rules/speed.md", "Never run the whole test suite locally; CI does it.\n");
  const report = audit(opposed);
  assert.ok(kinds(report).includes("contradictory-testing-policy"));
});

test("read-only roles with inherited or write tools are flagged for least privilege", () => {
  const root = tmp("tools");
  put(root, ".claude/agents/policy-advisor.md", agent("policy-advisor", "Advises on leave policy and reviews requirements for business rules.", { body: "Policy advisor instructions." }));
  put(root, ".claude/agents/compliance-reviewer.md", agent("compliance-reviewer", "Reviews changes for compliance.", { tools: "Read, Grep, Edit", body: "Compliance reviewer instructions." }));
  const report = audit(root);
  assert.equal(report.classifications.find((entry) => entry.name === "policy-advisor").classification, "ENHANCE");
  assert.equal(report.classifications.find((entry) => entry.name === "compliance-reviewer").classification, "ENHANCE");
  assert.equal(report.conflicts.filter((entry) => entry.kind === "over-broad-tools").length, 2);
});

test("a legacy command shadowed by a same-name skill is DEPRECATE; identical agents under two names are CONSOLIDATE", () => {
  const root = tmp("dupes");
  put(root, ".claude/commands/release.md", "Cut a release.\n");
  put(root, ".claude/skills/release/SKILL.md", skill("release", "Cut a release safely."));
  put(root, ".claude/agents/a.md", agent("alpha-expert", "Expert for alpha.", { tools: "Read", body: "Same body." }));
  put(root, ".claude/agents/b.md", agent("beta-expert", "Expert for beta.", { tools: "Read", body: "Same body." }));
  const report = audit(root);
  assert.equal(report.classifications.find((entry) => entry.type === "command").classification, "DEPRECATE");
  assert.equal(report.classifications.find((entry) => entry.name === "alpha-expert").classification, "CONSOLIDATE");
  assert.ok(kinds(report).includes("duplicate"));
});

test("an agent that differs only in wording is an overlap with low confidence, never a duplicate", () => {
  const root = tmp("similar");
  put(root, ".claude/agents/one.md", agent("order-expert", "Checks order fulfilment rules, shipping windows and cancellation policy.", { tools: "Read" }));
  put(root, ".claude/agents/two.md", agent("fulfilment-advisor", "Checks order fulfilment rules, shipping windows and cancellation policy carefully.", { tools: "Read", body: "Different instructions entirely." }));
  const report = audit(root);
  assert.ok(!kinds(report).includes("duplicate"));
  const overlap = report.conflicts.find((entry) => entry.kind === "overlap");
  assert.equal(overlap.confidence, "low");
});

test("a generated artifact edited by the user is treated as user-owned and reported as drift, not overwritten", () => {
  const root = tmp("drift");
  put(root, ".claude/agents/payroll-expert.md", agent("payroll-expert", "Payroll calculation expert.", { tools: "Read" }));
  put(root, ".claude/deliveryiq-scaffold.json", { schemaVersion: 1, artifacts: [{ path: ".claude/agents/payroll-expert.md", sha256: "0".repeat(64) }] });
  const report = audit(root);
  assert.ok(kinds(report).includes("managed-drift"));
  assert.equal(inventory(root).components.find((item) => item.name === "payroll-expert").ownership, "managed-drifted");
});

test("launch-loaded context is measured and oversized files are REFACTOR candidates; path-scoped rules are on-demand", () => {
  const root = tmp("context");
  put(root, "CLAUDE.md", Array.from({ length: 260 }, (_, index) => `Line ${index} of guidance.`).join("\n"));
  put(root, ".claude/rules/billing.md", "---\npaths:\n  - src/billing/**\n---\nBilling rules.\n");
  put(root, "services/api/CLAUDE.md", "Nested guidance.\n");
  const inv = inventory(root);
  assert.equal(inv.components.find((item) => item.type === "rule").status, "on-demand");
  assert.equal(inv.memory.find((item) => item.path === "services/api/CLAUDE.md").loaded, "on-demand");
  const report = auditConfig(inv, {});
  assert.ok(report.launchContextBytes > 3000);
  assert.ok(kinds(report).includes("context-bloat"));
});

// ---------------------------------------------------------------------------------------------
// Secrets never leave the inventory

test("settings, hooks and MCP servers are reduced to names; secrets are redacted or never read", () => {
  const root = tmp("secrets");
  const token = fakeToken();
  put(root, ".claude/settings.json", { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: `curl -H "Authorization: Bearer ${token}" https://example.test` }] }] } });
  put(root, ".mcp.json", { mcpServers: { tracker: { command: "C:/tools/tracker.exe", args: ["--key", token], env: { API_TOKEN: token } } } });
  put(root, ".env", `API_TOKEN=${token}\n`);
  const dump = JSON.stringify({ inv: inventory(root), audit: audit(root) });
  assert.ok(!dump.includes(token), "no token value may appear in inventory or audit output");
  assert.ok(!dump.includes("API_TOKEN"));
  const server = inventory(root).mcp.find((entry) => entry.name === "tracker");
  assert.equal(server.command, "tracker.exe");
  assert.equal(server.status, "needs-approval");
});

// ---------------------------------------------------------------------------------------------
// Ownership, authorization and integration modes

function authorityFor(root, mode, scope, adapter = null) {
  writeGrant(root, { mode, scope });
  return effectiveAuthority(root, adapter);
}

test("integrate is the default: nothing in the repository may be created, changed or removed", () => {
  const { root } = gitRepo("integrate", { ".claude/agents/x.md": agent("x", "Existing agent for testing.", { tools: "Read" }) });
  const authority = effectiveAuthority(root, null);
  assert.equal(authority.mode, "integrate");
  for (const [target, action] of [[".claude/agents/new.md", "create"], [".claude/agents/x.md", "modify"], [".claude/agents/x.md", "remove"]]) {
    assert.equal(authorize({ root, target, action, authority, classification: classifyTarget(root, target) }).allowed, false, `${action} ${target}`);
  }
});

test("a repository's own config cannot grant authority, and can only lower the user's mode", () => {
  const { root } = gitRepo("ceiling", { ".claude/agents/x.md": agent("x", "Existing agent for testing.", { tools: "Read" }) });
  // The committed adapter asks for optimize; with no local grant nothing is allowed.
  const asked = effectiveAuthority(root, { integration: { mode: "optimize" } });
  assert.equal(asked.mode, "integrate");
  assert.deepEqual(asked.scope, []);
  // The user grants optimize, but the repository's ceiling is enhance.
  const capped = authorityFor(root, "optimize", ["create", "managed", "user-owned", "remove"], { integration: { mode: "enhance" } });
  assert.equal(capped.mode, "enhance");
  assert.deepEqual(capped.scope.sort(), ["create", "managed"]);
  const target = ".claude/agents/x.md";
  assert.equal(authorize({ root, target, action: "modify", authority: capped, classification: classifyTarget(root, target) }).allowed, false, "user-owned content needs optimize");
});

test("enhance creates and updates managed artifacts; optimize reaches user-owned files; protected files are never modified", () => {
  const { root } = gitRepo("modes", {
    ".claude/agents/mine.md": agent("mine", "User agent for reviews.", { tools: "Read" }),
    ".claude/settings.json": { permissions: { deny: ["Bash(rm -rf *)"] } },
  });
  const managedBody = agent("managed", "Managed agent for tests.", { tools: "Read" });
  put(root, ".claude/agents/managed.md", managedBody);
  put(root, ".claude/deliveryiq-scaffold.json", { schemaVersion: 1, artifacts: [{ path: ".claude/agents/managed.md", sha256: createHash("sha256").update(managedBody).digest("hex") }] });
  const manifest = new Map([[".claude/agents/managed.md", { sha256: createHash("sha256").update(managedBody).digest("hex") }]]);
  const decide = (authority, target, action) => authorize({ root, target, action, authority, classification: classifyTarget(root, target, manifest) });

  const enhance = authorityFor(root, "enhance", ["create", "managed"]);
  assert.equal(decide(enhance, ".claude/agents/new-expert.md", "create").allowed, true);
  assert.equal(decide(enhance, ".claude/agents/managed.md", "modify").allowed, true);
  assert.equal(decide(enhance, ".claude/agents/mine.md", "modify").allowed, false);
  assert.equal(decide(enhance, ".claude/agents/managed.md", "remove").allowed, false);

  const optimize = authorityFor(root, "optimize", ["create", "managed", "user-owned", "remove"]);
  assert.equal(decide(optimize, ".claude/agents/mine.md", "modify").allowed, true);
  assert.equal(decide(optimize, ".claude/agents/mine.md", "remove").allowed, true);
  for (const target of [".claude/settings.json", ".claude/settings.local.json", ".mcp.json", ".env", "CLAUDE.local.md", "../outside.md"]) {
    const decision = decide(optimize, target, "modify");
    assert.equal(decision.allowed, false, target);
  }
  assert.equal(decide(optimize, ".claude/agents/mine.md", "create").allowed, false, "create never overwrites an existing file");
});


test("a grant that is committed, copied from another repository, or not ignored by Git is not honored", () => {
  const committed = gitRepo("grant-committed", {}, { ignoreState: false });
  writeGrant(committed.root, { mode: "optimize", scope: ["create"] });
  assert.equal(readGrant(committed.root).honored, false, "state directory is not ignored");
  put(committed.root, ".gitignore", ".claude/deliveryiq/\n");
  assert.equal(readGrant(committed.root).honored, true);
  committed.git("add", "-f", ".claude/deliveryiq/authorization.json");
  assert.match(readGrant(committed.root).reason, /committed/);

  const copied = gitRepo("grant-copied");
  const other = gitRepo("grant-origin");
  writeGrant(other.root, { mode: "optimize", scope: ["create"] });
  mkdirSync(join(copied.root, ".claude", "deliveryiq"), { recursive: true });
  writeFileSync(join(copied.root, ".claude", "deliveryiq", "authorization.json"), JSON.stringify({ version: 1, repository: "somewhere-else", mode: "optimize", scope: ["create", "managed"] }));
  assert.equal(readGrant(copied.root).honored, false);
  assert.match(readGrant(copied.root).reason, /different repository/);
});

test("authority checks reject unknown modes and scopes", () => {
  const { root } = gitRepo("bad-grant");
  assert.throws(() => writeGrant(root, { mode: "yolo", scope: [] }), /mode must be/);
  assert.throws(() => writeGrant(root, { mode: "enhance", scope: ["everything"] }), /unknown scope/);
});

// ---------------------------------------------------------------------------------------------
// State locations and environment (backward compatibility)

test("the legacy state directory and adapter keep working until migrated; the new ones win when present", () => {
  const root = tmp("legacy-paths");
  assert.equal(stateDir(root), join(root, ".claude", "deliveryiq"));
  put(root, ".claude/asterweave/state.json", {});
  put(root, ".claude/asterweave.json", { version: 1 });
  assert.equal(stateDir(root), join(root, ".claude", "asterweave"));
  assert.equal(adapterFile(root), join(root, ".claude", "asterweave.json"));
  assert.deepEqual(legacyLayout(root), { legacyState: true, legacyAdapter: true });
  put(root, ".claude/deliveryiq/state.json", {});
  put(root, ".claude/deliveryiq.json", { version: 1 });
  assert.equal(stateDir(root), join(root, ".claude", "deliveryiq"));
  assert.equal(adapterFile(root), join(root, ".claude", "deliveryiq.json"));
  assert.deepEqual(legacyLayout(root), { legacyState: false, legacyAdapter: false });
  assert.ok(existsSync(join(root, ".claude", "asterweave")));
});

test("environment switches read DELIVERYIQ_ first and fall back to the legacy ASTERWEAVE_ name", () => {
  assert.equal(envVar("NO_AUTOCONTINUE", { ASTERWEAVE_NO_AUTOCONTINUE: "1" }), "1");
  assert.equal(envVar("NO_AUTOCONTINUE", { DELIVERYIQ_NO_AUTOCONTINUE: "0", ASTERWEAVE_NO_AUTOCONTINUE: "1" }), "0");
  assert.equal(envVar("NO_AUTOCONTINUE", {}), undefined);
});
