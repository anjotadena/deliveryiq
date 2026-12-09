import test from "node:test";
import assert from "node:assert/strict";

import { classify, runCli } from "../scripts/doc-intel.mjs";
import { assessImpact, checkDoc, classifyDocRequest } from "../scripts/lib/docs.mjs";
import { agent, fakeToken, put, tmp } from "./config-fixture.mjs";

const options = (home) => ({ home, managed: null });
const reviewers = (plan) => plan.reviewers.map((entry) => entry.capability);

// A fictional HR product: the vocabulary comes from the fixture, nothing in the code under test names an industry.
function hrRepo({ expert = false } = {}) {
  const root = tmp("docs-hr");
  for (const file of ["PayrollRun", "PayrollItem", "PayrollPeriod", "PayslipBuilder"]) put(root, `src/modules/payroll/${file}.cs`, "// code\n");
  for (const file of ["LeaveRequest", "LeaveBalance", "LeavePolicy", "LeaveAccrual"]) put(root, `src/modules/leave/${file}.cs`, "// code\n");
  put(root, "src/api/routes/PayrollController.cs", "// code\n");
  put(root, "docs/README.md", "# Product\n## Payroll runs\n## Leave management\n");
  put(root, "docs/payroll-guide.md", "# Payroll guide\nRuns are created by `src/modules/payroll/PayrollRun.cs`.\n");
  if (expert) put(root, ".claude/agents/payroll-expert.md", agent("payroll-expert", "Payroll domain expert: validates payroll rules, pay periods, payroll runs and payslip calculations.", { tools: "Read, Grep, Glob" }));
  return root;
}

test("a simple README correction is low risk: no plan, no reviewers, no test suites", () => {
  for (const request of ["Fix typo in README", "Simple README correction", "fix the broken link in docs/setup.md"]) {
    const plan = classifyDocRequest({ request });
    assert.equal(plan.risk.tier, "low", request);
    assert.deepEqual(plan.reviewers, [], request);
    assert.equal(plan.budget.cycles, 0);
    assert.match(plan.phases.plan, /^skip/);
    assert.match(plan.validation.skip, /application test suites/);
  }
  // A wording fix in a sensitive area is still a wording fix.
  assert.equal(classifyDocRequest({ request: "fix a typo in the payroll guide" }).risk.tier, "low");
});

test("comprehensive documentation is a multi-document set with one targeted reviewer, not a full team", () => {
  const plan = classifyDocRequest({ request: "Create comprehensive documentation for this repository" });
  assert.equal(plan.documentType, "documentation-set");
  assert.equal(plan.risk.tier, "medium");
  assert.equal(plan.reviewers.length, 1);
  assert.equal(plan.budget.cycles, 1);
});

test("client-facing module documentation: external audience, discovered domains, the existing expert is reused", () => {
  const root = hrRepo({ expert: true });
  const plan = classify(root, "Document the payroll and leave modules for our clients", options(tmp("home")));
  assert.equal(plan.audience, "clients");
  assert.equal(plan.publication, "external");
  assert.equal(plan.risk.tier, "high", "payroll documentation for clients");
  assert.ok(reviewers(plan).includes("business-validation"));
  const payroll = plan.domains.find((entry) => entry.domain === "payroll");
  assert.equal(payroll.expert, "payroll-expert");
  assert.match(payroll.use, /reuse/);
  assert.ok(plan.existing.some((doc) => doc.path === "docs/payroll-guide.md"), "existing documentation is offered for reuse");
});

test("without a project expert the domain gets a temporary read-only consultation, not a new agent", () => {
  const plan = classify(hrRepo(), "Document the payroll module for our clients", options(tmp("home")));
  const payroll = plan.domains.find((entry) => entry.domain === "payroll");
  assert.equal(payroll.expert, null);
  assert.match(payroll.use, /temporary read-only consultation; do not create an agent/);
});

test("payroll rules documentation is high risk with domain and technical review, capped at two cycles", () => {
  const plan = classifyDocRequest({ request: "Document the payroll calculation rules and tax deductions", domains: [{ domain: "payroll", coveredBy: [] }] });
  assert.equal(plan.risk.tier, "high");
  assert.deepEqual(reviewers(plan).sort(), ["architecture-analysis", "business-validation"]);
  assert.equal(plan.budget.cycles, 2);
  assert.match(plan.validation.escalate, /verify each cited behavioral claim/);
});

test("architecture documentation is technical and high risk; a PRD is business, medium and proposed by nature", () => {
  const architecture = classifyDocRequest({ request: "Create a technical architecture document for developer onboarding" });
  assert.equal(architecture.documentType, "architecture");
  assert.equal(architecture.risk.tier, "high");
  assert.deepEqual(reviewers(architecture), ["architecture-analysis"]);

  const prd = classifyDocRequest({ request: "Generate a PRD for the proposed borrowing module" });
  assert.equal(prd.documentType, "prd");
  assert.equal(prd.risk.tier, "medium");
  assert.deepEqual(reviewers(prd), ["business-validation"]);

  for (const [lead, type] of [["architecture", "architecture"], ["onboarding", "onboarding"], ["product", "product-overview"]]) {
    assert.equal(classifyDocRequest({ request: `${lead} for the billing service` }).documentType, type, lead);
  }
});

test("critical documents need independent and security review and explicit approval for regulatory claims", () => {
  const plan = classifyDocRequest({ request: "Write the disaster recovery plan" });
  assert.equal(plan.risk.tier, "critical");
  assert.ok(reviewers(plan).includes("security-review"));
  assert.match(plan.budget.humanApproval, /required/);
  assert.equal(classifyDocRequest({ request: "Document our GDPR data retention obligations" }).risk.tier, "critical");
});

test("audit and update requests are recognized, and an update prefers the existing document", () => {
  const audit = classifyDocRequest({ request: "Audit and update existing documentation based on the current implementation" });
  assert.equal(audit.operation, "audit");
  assert.equal(audit.preferUpdate, true);
  assert.equal(classifyDocRequest({ request: "update the deployment guide for the new environment variables" }).operation, "update");
});

test("documentation impact: a public API change names the documents that cite it; internal and docs-only changes skip", () => {
  const root = hrRepo();
  const api = assessImpact(root, { files: ["src/api/routes/PayrollController.cs"] });
  assert.equal(api.needed, true);
  assert.deepEqual(Object.keys(api.categories), ["public-api"]);

  const cited = assessImpact(root, { files: ["src/modules/payroll/PayrollRun.cs"] });
  assert.equal(cited.needed, true);
  assert.deepEqual(cited.candidates.map((entry) => entry.path), ["docs/payroll-guide.md"]);

  const internal = assessImpact(root, { files: ["src/modules/leave/LeaveAccrual.cs"] });
  assert.equal(internal.needed, false);
  assert.match(internal.reason, /internal change/);

  const docsOnly = assessImpact(root, { files: ["docs/README.md", "tests/PayrollTests.cs", "src/ui/theme/app.css"] });
  assert.equal(docsOnly.needed, false);
  assert.match(docsOnly.next, /skip documentation/);

  for (const [file, category] of [["db/migrations/0042_add_period.sql", "database"], [".github/workflows/release.yml", "deployment"], [".env.example", "configuration"]]) {
    assert.ok(assessImpact(root, { files: [file] }).categories[category], file);
  }
});

test("document checks: broken links, unclosed fences and empty diagrams block; unverifiable citations warn", () => {
  const root = tmp("docs-check");
  put(root, "src/real.ts", "x\n");
  put(root, "docs/ok.md", "# Ok\nSee [guide](./guide.md) and [site](/docs/intro) and [web](https://example.com).\nCode in `src/real.ts`.\n");
  put(root, "docs/guide.md", "# Guide\n");
  const ok = checkDoc(root, "docs/ok.md");
  assert.deepEqual(ok.errors, []);
  assert.ok(ok.warnings.some((entry) => entry.kind === "site-link"), "site-absolute links are left to the site build");

  put(root, "docs/bad.md", "# Bad\n[missing](./nope.md)\nSee `src/ghost.ts`.\n```mermaid\n\n```\n```mermaid\nnot a diagram\n```\n```js\nopen\n");
  const bad = checkDoc(root, "docs/bad.md");
  const kinds = bad.errors.map((entry) => entry.kind);
  assert.ok(kinds.includes("broken-link"));
  assert.equal(kinds.filter((kind) => kind === "diagram").length, 2);
  assert.ok(kinds.includes("fence"));
  assert.ok(bad.warnings.some((entry) => entry.kind === "unverified-reference" && entry.detail === "src/ghost.ts"));
});

test("sensitive content: real credentials block, credential labels and personal emails warn, examples pass", () => {
  const root = tmp("docs-secret");
  const connection = ["postgres://app:", "S3cretPass9x", "@db.internal:5432/hr"].join("");
  put(root, "docs/leak.md", `# Setup\nGITHUB_TOKEN=${fakeToken()}\nDATABASE_URL=${connection}\n`);
  const leak = checkDoc(root, "docs/leak.md");
  assert.equal(leak.errors.filter((entry) => entry.kind === "secret").length, 2);
  assert.equal(JSON.stringify(leak).includes(fakeToken()), false, "the report never repeats the value");

  put(root, "docs/safe.md", "# Setup\nSet password: <your password>.\nThe api_key is stored in the vault.\nContact support@example.com.\nAsk jane.doe@corp-mail.io.\n");
  const safe = checkDoc(root, "docs/safe.md");
  assert.deepEqual(safe.errors, []);
  assert.ok(safe.warnings.some((entry) => entry.kind === "personal-data"));
  assert.ok(!safe.warnings.some((entry) => entry.kind === "personal-data" && entry.line === 4), "example.com is a safe placeholder");
});

test("reviewers are bounded agents: a matching workflow skill is not chosen, and the adapter can pin a reviewer agent", () => {
  const home = tmp("home");
  // A user-level workflow skill whose description happens to match the technical-review capability.
  put(home, ".claude/skills/cloud-review/SKILL.md", ["---", "name: cloud-review", "description: Architecture review of cloud workloads against design best practices and trade-offs.", "---", "", "Review."].join("\n"));
  const root = hrRepo();
  put(root, ".claude/agents/hr-reviewer.md", agent("hr-reviewer", "Reviews HR product documents.", { tools: "Read, Grep, Glob" }));

  const plan = classify(root, "Create a technical architecture document for developer onboarding", options(home));
  const technical = plan.reviewers.find((entry) => entry.capability === "architecture-analysis");
  assert.notEqual(technical.provider?.name, "cloud-review", "a workflow skill is never a reviewer");
  assert.ok(["plugin", "consult"].includes(technical.resolution));

  put(root, ".claude/deliveryiq.json", { version: 1, capabilities: { "business-validation": { agent: "hr-reviewer" } } });
  const pinned = classify(root, "Generate a PRD for the leave module", options(home));
  const business = pinned.reviewers.find((entry) => entry.capability === "business-validation");
  assert.equal(business.resolution, "configured");
  assert.equal(business.provider.name, "hr-reviewer");
});

test("the CLI exits non-zero when a document has errors and the skill's documentation route is invocable", () => {
  const root = tmp("docs-cli");
  put(root, "README.md", "# Tool\n[gone](./missing.md)\n");
  const output = [];
  assert.equal(runCli(["check", "README.md", "--root", root], (text) => output.push(text)), 1);
  assert.equal(JSON.parse(output[0]).ok, false);
  assert.equal(runCli(["impact", "--paths", "README.md", "--root", root], () => {}), 0);

  const plan = classify(tmp("empty"), "Write the onboarding guide for new developers", options(tmp("home")));
  assert.equal(plan.documentType, "onboarding");
  assert.ok(plan.reviewers.every((entry) => ["project", "user", "plugin", "configured", "consult", "provision"].includes(entry.resolution)));
});
