import test from "node:test";
import assert from "node:assert/strict";

import { discover, recordUse, route } from "../scripts/domain-intel.mjs";
import { profileStatus, refreshProfile } from "../scripts/repo-profile.mjs";
import { discoverDomains, routeTask } from "../scripts/lib/domains.mjs";
import { agent, put, tmp } from "./config-fixture.mjs";

const options = (home) => ({ home, managed: null });
const names = (result) => result.domains.map((entry) => entry.domain);
const capabilities = (plan) => plan.capabilities.map((entry) => entry.capability);

// A small HR/finance style repository. Nothing in the product code mentions an industry; the
// vocabulary below is simply what this fictional repository happens to use.
function hrRepo() {
  const root = tmp("hr");
  for (const file of ["PayrollRun", "PayrollItem", "PayrollPeriod", "PayslipBuilder"]) put(root, `src/modules/payroll/${file}.cs`, "// code\n");
  for (const file of ["LeaveRequest", "LeaveBalance", "LeavePolicy", "LeaveAccrual"]) put(root, `src/modules/leave/${file}.cs`, "// code\n");
  for (const file of ["LedgerEntry", "LedgerPosting", "LedgerAccount"]) put(root, `src/modules/ledger/${file}.cs`, "// code\n");
  put(root, "src/ui/theme/app.css", "body {}\n");
  put(root, "docs/README.md", "# Product\n## Payroll runs\n## Leave management\n## Ledger posting\n");
  return root;
}

test("domains are discovered from repository evidence, and a repository with no specialized vocabulary yields none", () => {
  const found = discoverDomains(hrRepo());
  for (const domain of ["payroll", "leave", "ledger"]) assert.ok(names(found).includes(domain), domain);
  const payroll = found.domains.find((entry) => entry.domain === "payroll");
  assert.ok(payroll.evidence.directories.some((dir) => dir.endsWith("payroll")));
  assert.ok(payroll.evidence.documentation.length > 0);

  const bare = tmp("no-domains");
  put(bare, "package.json", { name: "tool" });
  put(bare, "src/index.js", "x\n");
  put(bare, "src/utils/helpers.js", "x\n");
  put(bare, "README.md", "# Tool\n");
  assert.deepEqual(discoverDomains(bare).domains, []);
});

test("an existing suitable expert is reused; an uncovered domain gets a temporary consultation, not a new agent", () => {
  const root = hrRepo();
  put(root, ".claude/agents/payroll-specialist.md", agent("payroll-specialist", "Payroll calculation and statutory deduction expert.", { tools: "Read, Grep" }));
  const result = discover(root, options(tmp("home")));
  const payroll = result.domains.find((entry) => entry.domain === "payroll");
  assert.equal(payroll.recommendation, "reuse");
  assert.equal(payroll.coveredBy[0].name, "payroll-specialist");
  const leave = result.domains.find((entry) => entry.domain === "leave");
  assert.equal(leave.recommendation, "consult");
  assert.deepEqual(leave.coveredBy, []);
});

test("a persistent specialist is recommended only after recurring need, and an adapter mapping counts as coverage", () => {
  const root = hrRepo();
  const home = tmp("home");
  for (let count = 0; count < 2; count += 1) recordUse(root, "leave");
  assert.equal(discover(root, options(home)).domains.find((entry) => entry.domain === "leave").recommendation, "consult");
  recordUse(root, "leave");
  assert.equal(discover(root, options(home)).domains.find((entry) => entry.domain === "leave").recommendation, "provision");

  put(root, ".claude/agents/time-off-advisor.md", agent("time-off-advisor", "Advises on absence rules.", { tools: "Read" }));
  put(root, ".claude/deliveryiq.json", { version: 1, domains: { experts: { leave: "time-off-advisor" } } });
  const mapped = discover(root, options(home)).domains.find((entry) => entry.domain === "leave");
  assert.equal(mapped.recommendation, "reuse");
  assert.match(mapped.reason, /time-off-advisor/);
});

test("a UI-only change skips domain consultation and every executable review stage", () => {
  const root = hrRepo();
  const plan = route(root, { task: "Adjust the padding and colour of the payroll page header", paths: ["src/ui/theme/app.css"] }, options(tmp("home")));
  assert.equal(plan.kind, "style-only");
  assert.deepEqual(plan.domains, []);
  assert.deepEqual(capabilities(plan), ["implementation"]);
  assert.equal(plan.path, "lightweight");
  assert.match(plan.skipped[0], /domain consultation/);
});

test("a documentation change needs no tests, review agents or domain experts even when it mentions a risky area", () => {
  const root = hrRepo();
  const plan = route(root, { task: "Document the payroll payment authentication flow", paths: ["docs/payroll.md"] }, options(tmp("home")));
  assert.equal(plan.kind, "docs-only");
  assert.equal(plan.risk.tier, "low");
  assert.deepEqual(capabilities(plan), ["documentation"]);
  assert.equal(plan.validation.scope, "none-executable");
});

test("a payroll rule change pulls in requirements, domain validation and independent review; a cross-domain change names both domains", () => {
  const root = hrRepo();
  put(root, ".claude/agents/payroll-specialist.md", agent("payroll-specialist", "Payroll calculation and statutory deduction expert.", { tools: "Read, Grep" }));
  const plan = route(root, { task: "Change how payroll deducts unpaid leave from the salary", paths: ["src/modules/payroll/PayrollItem.cs", "src/modules/leave/LeaveBalance.cs"] }, options(tmp("home")));
  assert.equal(plan.risk.tier, "high");
  for (const wanted of ["implementation", "test-execution", "requirements-analysis", "code-review", "business-validation"]) assert.ok(capabilities(plan).includes(wanted), wanted);
  assert.deepEqual(plan.domains.map((entry) => entry.domain).sort(), ["leave", "payroll"]);
  assert.equal(plan.validation.scope, "full-gates-once");
  assert.equal(plan.collaboration.recursiveDelegation, false);
  assert.equal(plan.collaboration.initialConsultation, 1);
  const validation = plan.capabilities.find((entry) => entry.capability === "business-validation");
  assert.equal(validation.resolution, "consult", "no business-validation provider exists, so a temporary consultation is used");
});

test("a security-sensitive change adds the security reviewer; a small low-risk fix stays minimal", () => {
  const secure = routeTask({ task: "Rotate the session token on password reset", paths: ["src/auth/session.ts"], domains: [] });
  assert.ok(capabilities(secure).includes("security-review"));
  const small = routeTask({ task: "Fix off-by-one in the pagination helper", paths: ["src/pagination.ts"], domains: [] });
  assert.deepEqual(capabilities(small), ["implementation", "test-execution"]);
  assert.equal(small.risk.tier, "low");
  assert.equal(small.path, "lightweight");
  assert.equal(small.validation.scope, "targeted");
});

test("routing is deterministic", () => {
  const input = { task: "Add an export button to the report page", paths: ["src/report/export.ts"], domains: [] };
  assert.deepEqual(routeTask(input), routeTask(input));
});

// ---------------------------------------------------------------------------------------------
// Incremental profile

test("a profile refresh recomputes only the sections whose inputs changed", () => {
  const root = hrRepo();
  const home = tmp("home");
  put(root, "package.json", { name: "hr", scripts: { test: "node --test" } });
  const first = refreshProfile(root, options(home));
  assert.deepEqual(first.refreshed.sort(), ["config", "domains", "stack"]);

  const second = refreshProfile(root, options(home));
  assert.deepEqual(second.refreshed, []);
  assert.deepEqual(second.reused.sort(), ["config", "domains", "stack"]);

  put(root, "package.json", { name: "hr", scripts: { test: "node --test", lint: "node lint.mjs" } });
  assert.deepEqual(profileStatus(root, { home }).sections.filter((entry) => entry.state === "stale").map((entry) => entry.section), ["stack"]);
  const third = refreshProfile(root, options(home));
  assert.deepEqual(third.refreshed, ["stack"]);
  assert.deepEqual(third.reused.sort(), ["config", "domains"]);

  put(root, "CLAUDE.md", "# Instructions\n");
  const fourth = refreshProfile(root, options(home));
  assert.deepEqual(fourth.refreshed.sort(), ["config", "domains"]);
  assert.deepEqual(fourth.reused, ["stack"]);
});

test("the stored profile holds counts and names only: no secret-shaped values and no file contents", () => {
  const root = hrRepo();
  const home = tmp("home");
  put(root, "CLAUDE.md", "Internal note: deployment key is sk_live_not_a_real_value_for_test_only\n");
  refreshProfile(root, options(home));
  const stored = JSON.stringify(JSON.parse(JSON.stringify(profileStatus(root, { home }))));
  assert.ok(!stored.includes("sk_live"));
  const profile = JSON.stringify(JSON.parse(JSON.stringify(refreshProfile(root, { ...options(home), force: true }))));
  assert.ok(!profile.includes("sk_live"));
});
