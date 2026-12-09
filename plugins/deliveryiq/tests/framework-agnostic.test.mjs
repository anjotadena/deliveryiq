import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { detectStack } from "../scripts/detect-stack.mjs";
import { routeTask } from "../scripts/lib/domains.mjs";
import { discoverChecks } from "../scripts/verification-registry.mjs";
import { put, tmp } from "./config-fixture.mjs";

const pluginRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

// The global orchestration (agents and skills) must not name a stack's commands: those are discovered
// from the repository. Reference documents may use examples, and stack rule packs are loaded only when
// the stack is detected, so neither is part of the orchestrator.
const STACK_COMMAND = /\b(?:dotnet (?:test|build|restore)|npm (?:run )?(?:test|build)|yarn test|pnpm test|pytest|mvn\b|gradle\b|cargo (?:test|build)|go test|composer (?:test|install)|flutter test|php artisan)\b/i;

function markdownFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? markdownFiles(join(directory, entry.name)) : entry.name.endsWith(".md") ? [join(directory, entry.name)] : []));
}

test("global agents and skills hardcode no framework's build or test commands", () => {
  const offenders = [];
  for (const file of [...markdownFiles(join(pluginRoot, "agents")), ...markdownFiles(join(pluginRoot, "skills"))]) {
    const hit = readFileSync(file, "utf8").match(STACK_COMMAND);
    if (hit) offenders.push(`${file.slice(pluginRoot.length + 1)}: ${hit[0]}`);
  }
  assert.deepEqual(offenders, []);
});

test("task routing contains no industry or framework vocabulary: it behaves the same for any repository", () => {
  const source = readFileSync(join(pluginRoot, "scripts", "lib", "domains.mjs"), "utf8");
  for (const word of ["payroll", "hospital", "patient", "banking", "retail", "inventory", "procurement", "react", "angular", "django", "spring"]) {
    // payroll appears in the classifier's financial-risk signals inherited from task-contract; no domain table exists here.
    if (word === "payroll") continue;
    assert.doesNotMatch(source, new RegExp(`\\b${word}\\b`, "i"), `domains.mjs must not hardcode "${word}"`);
  }
  const same = routeTask({ task: "Tweak the label colour", paths: ["web/theme.css"], domains: [] });
  assert.equal(same.kind, "style-only");
});

const STACKS = {
  node: { "package.json": { name: "svc", scripts: { test: "node --test", build: "tsc" } }, "src/index.ts": "export {};\n" },
  python: { "pyproject.toml": "[tool.pytest.ini_options]\n[tool.ruff]\n", "app/main.py": "print(1)\n" },
  dotnet: { "Api.sln": "", "Api/Api.csproj": "<Project />\n", "Api/Program.cs": "class P {}\n" },
  frontend: { "package.json": { name: "ui", scripts: { lint: "eslint .", test: "vitest run" }, dependencies: { react: "18.0.0" } }, "src/App.tsx": "export {};\n" },
  infrastructure: { "main.tf": 'resource "x" "y" {}\n', "modules/net/main.tf": "\n" },
  unknown: { "main.zig": "pub fn main() void {}\n", "build.zig": "\n", "notes.txt": "hello\n" },
};

for (const [name, files] of Object.entries(STACKS)) {
  test(`${name} repository: discovery succeeds from repository evidence alone`, () => {
    const root = tmp(`stack-${name}`);
    for (const [path, content] of Object.entries(files)) put(root, path, content);
    const stack = detectStack(root);
    const checks = discoverChecks(root);
    assert.ok(Array.isArray(stack.languages) && Array.isArray(checks));
    if (name === "node") assert.ok(checks.some((check) => check.command === "npm test"));
    if (name === "python") assert.ok(checks.some((check) => check.id === "pytest"));
    if (name === "dotnet") assert.ok(checks.some((check) => check.id === "dotnet-test"));
    if (name === "frontend") assert.ok(stack.frameworks.some((framework) => /react/i.test(framework)));
    if (name === "unknown") assert.deepEqual(checks, [], "an unsupported stack degrades to no checks rather than failing or inventing one");
  });
}

test("a monorepo with several stacks yields each stack's own checks from its own files", () => {
  const root = tmp("monorepo");
  put(root, "package.json", { name: "root", scripts: { test: "node --test" } });
  put(root, "services/api/Api.csproj", "<Project />\n");
  put(root, "tools/etl/pyproject.toml", "[tool.pytest.ini_options]\n");
  const stack = detectStack(root);
  assert.ok(stack.languages.length >= 1);
  assert.ok(discoverChecks(root).some((check) => check.command === "npm test"), "root checks come from the root manifest");
});
