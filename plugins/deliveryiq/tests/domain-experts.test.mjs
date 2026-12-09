import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { assess, brief, discover, recordUse, route, runCli } from "../scripts/domain-intel.mjs";
import { inventoryConfig } from "../scripts/lib/config-inventory.mjs";
import { readManifest } from "../scripts/lib/domain-experts.mjs";
import { writeGrant } from "../scripts/lib/ownership.mjs";
import { refreshProfile } from "../scripts/repo-profile.mjs";
import { applyBlueprint, validateBlueprint, verifyScaffold } from "../scripts/scaffold-repo.mjs";
import { agent, gitRepo, put, tmp } from "./config-fixture.mjs";

const options = (home = tmp("home")) => ({ home, managed: null });
const actionOf = (result, domain) => result.assessments.find((entry) => entry.domain === domain)?.action;
const cli = (args) => {
  const out = [];
  const code = runCli(args, (text) => out.push(text));
  return { code, value: JSON.parse(out.join("\n")) };
};

// A fictional ERP-style product. Business words live only in this fixture, never in the code under test.
const ERP = {
  "README.md": "# Product\n## Payroll runs\n## Leave management\n## Ledger posting\n",
  "src/modules/payroll/PayrollRun.cs": "x", "src/modules/payroll/PayrollItem.cs": "x", "src/modules/payroll/PayslipBuilder.cs": "x", "src/modules/payroll/DeductionRule.cs": "x",
  "src/modules/leave/LeaveRequest.cs": "x", "src/modules/leave/LeaveBalance.cs": "x", "src/modules/leave/LeaveAccrual.cs": "x",
  "src/modules/ledger/LedgerEntry.cs": "x", "src/modules/ledger/LedgerPosting.cs": "x", "src/modules/ledger/JournalBatch.cs": "x",
  "db/migrations/0001_payroll.sql": "x", "tests/PayrollRunTests.cs": "x",
  "src/infrastructure/plugin/PluginLoader.cs": "x", "src/infrastructure/plugin/PluginHost.cs": "x", "src/infrastructure/plugin/PluginCache.cs": "x",
};
const erp = (extra = {}) => gitRepo("erp", { ...ERP, ...extra });

test("domains need documentation plus code evidence; technical vocabulary stays INVESTIGATE, and a stack without a known manifest still works", () => {
  const { root } = erp();
  const result = discover(root, options());
  const byName = Object.fromEntries(result.domains.map((entry) => [entry.domain, entry]));
  assert.equal(byName.payroll.confidence, "confirmed");
  assert.deepEqual(byName.payroll.evidenceKinds, ["structure", "code", "contracts", "tests", "documentation"]);
  assert.ok(byName.payroll.vocabulary.includes("payslip"), "distinctive vocabulary comes from the domain's own file names");
  assert.notEqual(byName.plugin?.confidence, "confirmed", "a technical module with no documentation is not a business domain");
  assert.equal(actionOf(assess(root, options()), "plugin") ?? "INVESTIGATE", "INVESTIGATE");

  // Elixir: no manifest DeliveryIQ knows, same evidence rules. (Word forms are not merged: "invoice" and
  // "invoicing" are different words to discovery, a documented limitation.)
  const elixir = gitRepo("elixir", { "README.md": "# Shop\n## Billing\n", "lib/billing/billing_cycle.ex": "x", "lib/billing/billing_tax.ex": "x", "lib/billing/billing_credit.ex": "x" });
  assert.equal(discover(elixir.root, options()).domains.find((entry) => entry.domain === "billing")?.confidence, "confirmed");

  const tool = gitRepo("cli-tool", { "README.md": "# Tool\n## Usage\n", "src/index.js": "x", "src/utils/helpers.js": "x" });
  assert.deepEqual(assess(tool.root, options()).assessments, [], "a repository with no business vocabulary needs no expert");
});

test("assessment: no agent -> TEMPORARY, suitable -> REUSE, writable or vague -> ENHANCE, two owners -> CONSOLIDATE, ignored -> SKIP", () => {
  const { root } = erp({
    ".claude/agents/payroll-specialist.md": agent("payroll-specialist", "Payroll calculation, statutory deduction and pay period expert for this product.", { tools: "Read, Grep, Glob" }),
    ".claude/agents/leave-helper.md": agent("leave-helper", "Leave helper.", { tools: "Read, Edit, Bash" }),
    ".claude/agents/ledger-a.md": agent("ledger-a", "Ledger posting and journal balancing reviewer for the finance module.", { tools: "Read" }),
    ".claude/agents/ledger-b.md": agent("ledger-b", "Second ledger reviewer covering journal entries and postings in the product.", { tools: "Read" }),
  });
  const result = assess(root, options());
  assert.equal(actionOf(result, "payroll"), "REUSE");
  assert.equal(actionOf(result, "leave"), "ENHANCE");
  assert.match(result.assessments.find((entry) => entry.domain === "leave").reason, /read-only.*description too short/s);
  assert.equal(actionOf(result, "ledger"), "CONSOLIDATE");

  const bare = erp();
  assert.equal(actionOf(assess(bare.root, options()), "leave"), "TEMPORARY");
  put(bare.root, ".claude/deliveryiq.json", { version: 1, domains: { ignore: ["leave"] } });
  assert.equal(actionOf(assess(bare.root, options()), "leave"), "SKIP");

  // A disallowedTools list that removes every write tool makes an inheriting agent read-only.
  const guarded = erp({ ".claude/agents/payroll-guard.md": "---\nname: payroll-guard\ndescription: Payroll rules, deductions and pay periods reviewer for this product.\ndisallowedTools: Edit, Write, MultiEdit, NotebookEdit, Bash, PowerShell\n---\n\nAdvise.\n" });
  assert.equal(actionOf(assess(guarded.root, options()), "payroll"), "REUSE");
});

test("activation follows business meaning: technical, security and presentation changes load context only", () => {
  const { root } = erp();
  const home = tmp("home");
  const ids = (plan) => plan.domains.map((entry) => entry.domain).sort();

  const rule = route(root, { task: "Change the deduction rules for unpaid leave in payroll", paths: [] }, options(home));
  assert.deepEqual(ids(rule), ["leave", "payroll"]);
  assert.equal(rule.crossDomain, true);

  const posting = route(root, { task: "Post each payroll run to the journal", paths: [] }, options(home));
  assert.deepEqual(ids(posting), ["ledger", "payroll"], "vocabulary (journal) brings in the ledger domain");

  const pagination = route(root, { task: "Add pagination to the payroll run list", paths: ["src/modules/payroll/PayrollRun.cs"] }, options(home));
  assert.deepEqual(pagination.domains, []);
  assert.match(pagination.domainContext[0].why, /technical change/);

  const security = route(root, { task: "Fix SQL injection in the payroll export endpoint", paths: [] }, options(home));
  assert.deepEqual(security.domains, []);
  assert.ok(security.capabilities.some((entry) => entry.capability === "security-review"));

  const styling = route(root, { task: "Make the payroll header bold", paths: ["src/ui/payroll.css"] }, options(home));
  assert.deepEqual(styling.domains, []);
  assert.deepEqual(route(root, { task: "Document payroll", paths: ["docs/payroll.md"] }, options(home)).domains, []);
});

test("a consultation brief scopes each expert to its own evidence, reuses an existing expert, and bounds the rounds", () => {
  const { root } = erp({ ".claude/agents/payroll-specialist.md": agent("payroll-specialist", "Payroll calculation, statutory deduction and pay period expert for this product.", { tools: "Read, Grep, Glob" }) });
  const plan = brief(root, { task: "Post each payroll run to the journal with balanced entries", paths: ["src/modules/ledger/LedgerPosting.cs"] }, options());
  const payroll = plan.consult.find((entry) => entry.domain === "payroll");
  const ledger = plan.consult.find((entry) => entry.domain === "ledger");
  assert.deepEqual(payroll.provider, { kind: "existing", agent: "payroll-specialist", path: ".claude/agents/payroll-specialist.md" });
  assert.equal(ledger.provider.kind, "temporary");
  assert.equal(ledger.provider.agent, "general-purpose");
  assert.ok(ledger.evidence.every((path) => !path.includes("/payroll/")), "the ledger expert gets no payroll evidence");
  assert.match(ledger.prompt, /name dependencies on payroll without analyzing them/);
  assert.match(ledger.prompt, /Read-only/);
  assert.equal(plan.bounds.parallel, true);
  assert.equal(plan.bounds.initialConsultation, 1);

  const none = brief(root, { task: "Rename a private helper in the payroll module", paths: [] }, options());
  assert.deepEqual(none.consult, []);
  assert.equal(none.bounds, null);
});

test("recording: one task counts once toward recurrence, a repeat is a duplicate unless it is a revalidation, verdicts are validated", () => {
  const { root } = erp();
  assert.equal(recordUse(root, "leave", { task: "T-1", verdict: "PASS" }).count, 1);
  const repeat = recordUse(root, "leave", { task: "T-1", verdict: "PASS" });
  assert.equal(repeat.count, 1);
  assert.equal(repeat.duplicate, true);
  assert.equal(recordUse(root, "leave", { task: "T-1", verdict: "PASS_WITH_ASSUMPTIONS", revalidation: true }).duplicate, false);
  assert.throws(() => recordUse(root, "leave", { verdict: "APPROVED" }), /verdict must be one of/);
  recordUse(root, "leave", { task: "T-2" });
  recordUse(root, "leave", { task: "T-3" });
  assert.equal(actionOf(assess(root, options()), "leave"), "CREATE", "three distinct tasks justify a persistent expert");
});

test("provisioning: denied without the user's grant, then created read-only, idempotent, tracked, and invocable as a native agent", () => {
  const { root } = erp();
  for (const task of ["T-1", "T-2", "T-3"]) recordUse(root, "leave", { task });

  const denied = cli(["provision", "leave", "--root", root, "--home", tmp("home")]);
  assert.equal(denied.code, 1);
  assert.equal(denied.value.status, "denied");

  // The repository's own config cannot grant: an adapter ceiling of optimize without a local grant still denies.
  put(root, ".claude/deliveryiq.json", { version: 1, integration: { mode: "optimize" } });
  assert.equal(cli(["provision", "leave", "--root", root, "--home", tmp("home")]).value.status, "denied");

  writeGrant(root, { mode: "enhance", scope: ["create", "managed"] });
  const created = cli(["provision", "leave", "--root", root, "--home", tmp("home")]);
  assert.equal(created.value.status, "created", JSON.stringify(created.value));
  assert.equal(created.value.path, ".claude/agents/leave-expert.md");
  assert.match(created.value.activation, /within seconds/);

  const text = readFileSync(join(root, created.value.path), "utf8");
  const frontmatter = text.split("---")[1];
  assert.deepEqual(frontmatter.trim().split("\n").map((line) => line.split(":")[0]), ["name", "description", "tools"], "only supported fields; no model is pinned");
  assert.match(frontmatter, /tools: Read, Grep, Glob/);
  assert.match(text, /never approve on a stakeholder's behalf/);
  assert.doesNotMatch(text, /\b(?:must|shall) (?:deduct|accrue|pay)\b/i, "no business rules are invented");

  const loaded = inventoryConfig(root, options()).components.find((item) => item.name === "leave-expert");
  assert.equal(loaded.frontmatterValid, true);
  assert.equal(loaded.ownership, "managed");
  assert.equal(actionOf(assess(root, options()), "leave"), "REUSE", "the new expert now covers the domain");

  assert.equal(cli(["provision", "leave", "--root", root, "--home", tmp("home")]).value.status, "unchanged");
  assert.equal(readManifest(root).artifacts.filter((entry) => entry.kind === "domain-expert").length, 1, "no duplicate on repeat");
  assert.deepEqual(verifyScaffold(root).errors, [], "the managed expert is not drift");
});

test("ownership: a user's edit makes the expert theirs; retire needs the remove scope and never touches user-owned agents", () => {
  const { root } = erp();
  for (const task of ["T-1", "T-2", "T-3"]) recordUse(root, "leave", { task });
  writeGrant(root, { mode: "enhance", scope: ["create", "managed"] });
  const { value } = cli(["provision", "leave", "--root", root]);
  const file = join(root, value.path);

  writeFileSync(file, `${readFileSync(file, "utf8")}\nOur policy: see docs/leave-policy.md.\n`);
  const edited = readFileSync(file, "utf8");
  assert.equal(cli(["provision", "leave", "--root", root]).value.status, "user-owned");
  assert.equal(readFileSync(file, "utf8"), edited, "a global refresh never overwrites a local customization");
  assert.equal(cli(["retire", "leave", "--root", root]).value.status, "user-owned");

  const clean = erp();
  for (const task of ["T-1", "T-2", "T-3"]) recordUse(clean.root, "leave", { task });
  writeGrant(clean.root, { mode: "enhance", scope: ["create", "managed"] });
  cli(["provision", "leave", "--root", clean.root]);
  assert.equal(cli(["retire", "leave", "--root", clean.root]).value.status, "denied", "enhance mode cannot remove");
  writeGrant(clean.root, { mode: "optimize", scope: ["create", "managed", "remove"] });
  assert.equal(cli(["retire", "leave", "--root", clean.root]).value.status, "removed");
  assert.equal(cli(["retire", "leave", "--root", clean.root]).value.status, "not-managed");
});

test("a change to domain knowledge refreshes only the domain section of the profile", () => {
  const { root } = erp({ "docs/domains/leave.md": "# Leave\n## Rules\n" });
  const home = tmp("home");
  refreshProfile(root, { home, managed: null });
  writeFileSync(join(root, "docs/domains/leave.md"), "# Leave\n## Rules\n- Accrual is monthly. Source: policy HR-07.\n");
  const second = refreshProfile(root, { home, managed: null });
  assert.deepEqual(second.refreshed, ["domains"]);
});

test("re-applying a scaffold (init) keeps a provisioned expert managed and not stale", () => {
  const { root } = erp();
  for (const task of ["T-1", "T-2", "T-3"]) recordUse(root, "leave", { task });
  writeGrant(root, { mode: "enhance", scope: ["create", "managed"] });
  cli(["provision", "leave", "--root", root]);
  const content = "# Repository instructions\n\nSee `README.md`.\n";
  const blueprint = { schemaVersion: 1, pluginVersion: "0.8.0", summary: "re-init", artifacts: [{ path: "CLAUDE.md", kind: "instructions", operation: "create", rationale: "evidence", evidence: ["README.md"], content }] };
  const plan = validateBlueprint(blueprint, root);
  assert.equal(plan.valid, true, plan.errors.join("; "));
  applyBlueprint(blueprint, { root, approval: plan.approvalDigest });
  const expert = readManifest(root).artifacts.find((entry) => entry.kind === "domain-expert");
  assert.equal(expert.stale, false);
  assert.deepEqual(verifyScaffold(root).warnings.filter((warning) => warning.includes("leave-expert")), []);
});

test("lifecycle: an expert whose domain disappears is DEPRECATE; an unconfirmed or already-covered domain is never provisioned", () => {
  const { root } = erp();
  for (const task of ["T-1", "T-2", "T-3"]) recordUse(root, "leave", { task });
  writeGrant(root, { mode: "enhance", scope: ["create", "managed"] });
  cli(["provision", "leave", "--root", root]);
  rmSync(join(root, "src/modules/leave"), { recursive: true, force: true });
  writeFileSync(join(root, "README.md"), "# Product\n## Payroll runs\n## Ledger posting\n");
  const deprecated = assess(root, options()).assessments.find((entry) => entry.action === "DEPRECATE");
  assert.equal(deprecated.domain, "leave");

  assert.equal(cli(["provision", "plugin", "--root", root]).value.status, "insufficient-evidence");
  assert.equal(cli(["provision", "warehouse", "--root", root]).value.status, "unknown-domain");
  const covered = erp({ ".claude/agents/payroll-specialist.md": agent("payroll-specialist", "Payroll calculation, statutory deduction and pay period expert for this product.", { tools: "Read" }) });
  writeGrant(covered.root, { mode: "enhance", scope: ["create", "managed"] });
  assert.equal(cli(["provision", "payroll", "--root", covered.root]).value.status, "covered");
});
