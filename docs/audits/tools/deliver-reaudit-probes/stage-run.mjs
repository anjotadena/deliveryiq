// Staged gate with dependent stages (build writes dist/, unit tests dist/), as the schema's own example suggests.
// usage: node stage-run.mjs <plugin-root>
import { pathToFileURL } from "node:url";
const root = process.argv[2];
const load = (p) => import(pathToFileURL(`${root}/${p}`).href);
const { executeCheck } = await load("scripts/verification-registry.mjs");
const { cleanup, makeRepo, edit } = await load("tests/task-fixture.mjs");
const env = { ...process.env };
delete env.DELIVERYIQ_PERMISSION_MODE;
const gate = { id: "merge-gate", command: "node unit.mjs", source: "unit.mjs", final: true, stages: [{ id: "build", command: "node build.mjs" }, { id: "unit", command: "node unit.mjs" }] };
const repo = makeRepo({
  extra: {
    ".gitignore": ".claude/deliveryiq/\ndist/\n",
    "build.mjs": "import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';\nmkdirSync('dist', { recursive: true });\nwriteFileSync('dist/out.txt', readFileSync('value.txt', 'utf8'));\nconsole.log('built');\n",
    "unit.mjs": "import { readFileSync } from 'node:fs';\nconst v = readFileSync('dist/out.txt', 'utf8').trim();\nif (v !== 'ok') { console.error('FAIL built output is ' + v); process.exit(1); }\nconsole.log('PASS');\n",
  },
  config: { version: 1, qualityGates: { required: [gate] } },
});
const runs = [];
try {
  const show = (label) => { const r = executeCheck(repo, "merge-gate", { env }); runs.push({ label, status: r.status, order: r.stages.map((s) => `${s.id}:${s.status}`).join(" ") }); };
  show("1: value bad");
  edit(repo, "value.txt", "ok");
  show("2: fixed the source");
  show("3: re-run, no edit");
  show("4: re-run, no edit");
} finally {
  cleanup(repo);
}
console.log(JSON.stringify(runs, null, 1));
