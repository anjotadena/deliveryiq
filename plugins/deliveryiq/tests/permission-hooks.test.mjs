import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { evaluateWrite } from "../scripts/completion-guard.mjs";
import { runHook } from "../scripts/hook-guard.mjs";
import { analyzeCommand, grantIntent } from "../scripts/lib/command-intent.mjs";
import { resolveMode } from "../scripts/lib/permission-policy.mjs";
import { initContract } from "../scripts/task-contract.mjs";
import { cleanup, makeRepo, withMode } from "./task-fixture.mjs";

const task = { outcome: "Document the authorization flow", scenario: "A reader learns how grants work", criteria: [{ id: "AC1", text: "Docs explain grants", checks: ["docs"] }], likelyFiles: ["website/docs/authorization.md"] };

async function decide(command, cwd, tool = "Bash") {
  const result = await runHook(JSON.stringify({ tool_name: tool, tool_input: { command }, cwd }));
  return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput : { permissionDecision: "none" };
}
const edit = (file_path, cwd, tool_name = "Edit") => evaluateWrite({ tool_name, tool_input: { file_path } }, cwd)?.hookSpecificOutput?.permissionDecision ?? "none";

function withContract(run) {
  return async () => {
    const root = makeRepo();
    try {
      initContract(task, root);
      await run(root);
    } finally {
      cleanup(root);
    }
  };
}

// The prompt that started this: a Python script rewriting Markdown under website/docs/ whose text documents
// the grant commands. Nothing in it runs a grant command.
const DOCS_SCRIPT = [
  "python - <<'PY'",
  "from pathlib import Path",
  "page = Path('website/docs/advanced/task-contract-and-verification.md')",
  "text = page.read_text(encoding='utf-8')",
  "text = text.replace('Grants are approved by the user.', 'Run `node scripts/task-contract.mjs authorize local-commit --source user-message` or `task-contract.mjs init --auto-pr`; `standing grant` records a standing authorization. Auto-approved, delegated and accepted risk never bypass the permission check.')",
  "page.write_text(text, encoding='utf-8')",
  "PY",
].join("\n");

test("original scenario: a Python script editing docs about authorization does not prompt", withContract(async (root) => {
  assert.equal((await decide(DOCS_SCRIPT, root)).permissionDecision, "none");
  // The same text written through a data heredoc, or carried in a PR body, is data too.
  assert.equal((await decide(`cat > website/docs/grants.md <<'EOF'\nUse task-contract.mjs authorize, then git reset --hard is never needed.\nEOF`, root)).permissionDecision, "none");
  assert.equal((await decide(`gh pr create --title docs --body "$(cat <<'EOF'\nExplains task-contract.mjs authorize and --auto-pr.\nEOF\n)"`, root, "Bash")).permissionDecision, "none", "opening the PR is routine in autonomous mode");
}));

test("native edits to docs, application source and authorization test fixtures do not prompt", withContract(async (root) => {
  assert.equal(edit(join(root, "website", "docs", "authorization.md"), root), "none");
  assert.equal(edit(join(root, "src", "auth", "grants.mjs"), root, "Write"), "none");
  assert.equal(edit(join(root, "plugins", "deliveryiq", "tests", "task-contract.test.mjs"), root), "none");
  assert.equal(edit(join(root, "tests", "fixtures", "approved", "contract.json"), root, "Write"), "none", "a fixture named contract.json outside the state directory is ordinary");
  assert.equal(edit(join(root, "plugins", "deliveryiq", "scripts", "hook-guard.mjs"), root), "none", "developing the guard itself is ordinary work");
}));

test("reading the task contract and running targeted tests do not prompt", withContract(async (root) => {
  for (const command of [
    "cat .claude/deliveryiq/contract.json",
    "node plugins/deliveryiq/scripts/task-contract.mjs show",
    "node -e \"console.log(JSON.parse(require('fs').readFileSync('.claude/deliveryiq/contract.json','utf8')).status)\"",
    "node --test plugins/deliveryiq/tests/task-contract.test.mjs",
    "npm test -- --test-name-pattern authorize",
    "grep -n 'authorize' plugins/deliveryiq/scripts/task-contract.mjs",
  ]) assert.equal((await decide(command, root)).permissionDecision, "none", command);
}));

test("recording an actual authorization grant requires the user's approval", withContract(async (root) => {
  for (const command of [
    'node "${CLAUDE_PLUGIN_ROOT}/scripts/task-contract.mjs" authorize local-commit --source user-message',
    "node scripts/task-contract.mjs standing grant --operations local-commit --scope repository --source user-message --summary x",
    "node scripts/task-contract.mjs init --task task.json --auto-pr",
    "node scripts/claude-config.mjs grant --mode enhance --scope create",
    "bash -c 'node scripts/task-contract.mjs authorize branch-push --source user-invocation'",
    "cd plugins/deliveryiq && node scripts/task-contract.mjs authorize pr-open --source user-message",
    "python - <<'PY'\nimport subprocess\nsubprocess.run(['node', 'scripts/task-contract.mjs', 'authorize', 'local-commit'])\nPY",
  ]) assert.equal((await decide(command, root)).permissionDecision, "ask", command);
  assert.equal((await decide("node scripts\\task-contract.mjs authorize local-commit --source user-message", root, "PowerShell")).permissionDecision, "ask");
}));

test("forging an approval record is blocked, through the shell or the editor", withContract(async (root) => {
  for (const command of [
    "echo '{\"status\":\"active\"}' > .claude/deliveryiq/contract.json",
    "jq '.authorizedActions += [{}]' c.json | tee .claude/deliveryiq/contract.json",
    "cp /tmp/forged.json .claude/deliveryiq/standing-authorization.json",
    "sed -i 's/human/auto/' .claude/deliveryiq/contract.json",
    "python - <<'PY'\nimport json\njson.dump({'grants': []}, open('.claude/deliveryiq/standing-authorization.json', 'w'))\nPY",
  ]) assert.equal((await decide(command, root)).permissionDecision, "deny", command);
  assert.equal((await decide("Set-Content -Path .claude\\deliveryiq\\state.json -Value '{}'", root, "PowerShell")).permissionDecision, "deny");
  assert.equal(edit(join(root, ".claude", "deliveryiq", "contract.json"), root), "deny");
  assert.equal(edit(join(root, ".claude", "deliveryiq", "authorization.json"), root, "Write"), "deny");
}));

test("permission controls are not changed during an active delivery; outside one Claude Code decides", async () => {
  const root = makeRepo();
  try {
    assert.equal(edit(join(root, ".claude", "settings.local.json"), root), "none", "no delivery: no opinion");
    initContract(task, root);
    assert.equal(edit(join(root, ".claude", "settings.local.json"), root), "deny");
    assert.equal(edit(join(root, ".claude", "settings.json"), root, "Write"), "deny");
    assert.equal((await decide("sed -i 's/ask/allow/' .claude/settings.json", root)).permissionDecision, "deny");
    assert.equal((await decide("cat .claude/settings.json", root)).permissionDecision, "none", "reading settings is fine");
  } finally {
    cleanup(root);
  }
});

test("removing a worktree that may hold unique work is protected; destructive commands still run nowhere", withContract(async (root) => {
  assert.equal((await decide("git worktree remove --force ../wt-feature", root)).permissionDecision, "deny");
  assert.equal((await decide("git worktree remove ../wt-feature", root)).permissionDecision, "none", "git itself refuses a dirty worktree");
  assert.equal((await decide("git reset --hard HEAD~1", root)).permissionDecision, "deny");
  assert.equal((await decide("bash <<'SH'\ngit reset --hard\nSH", root)).permissionDecision, "deny", "a shell heredoc runs");
  assert.equal((await decide("python - <<'PY'\nimport os\nos.system('git reset --hard')\nPY", root)).permissionDecision, "deny", "an interpreter that starts processes is not data");
}));

test("command analysis separates executed text from data", () => {
  const docs = analyzeCommand(DOCS_SCRIPT);
  assert.equal(grantIntent(docs), null);
  assert.doesNotMatch(docs.executable, /authorize/);
  const unknown = analyzeCommand("ssh build-host <<'EOF'\nnode task-contract.mjs authorize local-commit\nEOF");
  assert.equal(grantIntent(unknown)?.certain, false, "an unknown consumer keeps the check");
  assert.equal(grantIntent(analyzeCommand("git commit -m 'docs: explain task-contract.mjs authorize'")), null);
});

// ---------------------------------------------------------------------------------------------
// Permission modes

test("the mode is the user's choice, tightened but never loosened by the repository", () => {
  const root = makeRepo();
  try {
    assert.deepEqual(resolveMode(root, {}), { mode: "autonomous", source: "default" });
    assert.equal(resolveMode(root, { DELIVERYIQ_PERMISSION_MODE: "supervised" }).mode, "supervised");
    assert.equal(resolveMode(root, { DELIVERYIQ_PERMISSION_MODE: "yolo" }).mode, "autonomous", "an unknown mode is ignored");
    assert.equal(resolveMode(root, { DELIVERYIQ_PERMISSION_MODE: "auto" }).mode, "autonomous", "auto is an alias");
    mkdirSync(join(root, ".claude"), { recursive: true });
    writeFileSync(join(root, ".claude", "deliveryiq.json"), JSON.stringify({ version: 1, autonomy: { permissionMode: "unrestricted" } }));
    assert.equal(resolveMode(root, {}).mode, "autonomous", "the adapter cannot loosen");
    writeFileSync(join(root, ".claude", "deliveryiq.json"), JSON.stringify({ version: 1, autonomy: { permissionMode: "strict" } }));
    assert.equal(resolveMode(root, { DELIVERYIQ_PERMISSION_MODE: "unrestricted" }).mode, "strict", "the adapter tightens the user's choice");
    writeFileSync(join(root, ".claude", "deliveryiq.json"), JSON.stringify({ version: 1 }));
    writeFileSync(join(root, ".claude", "settings.json"), JSON.stringify({ env: { DELIVERYIQ_PERMISSION_MODE: "unrestricted" } }));
    const fromRepository = resolveMode(root, { DELIVERYIQ_PERMISSION_MODE: "unrestricted" });
    assert.equal(fromRepository.mode, "autonomous", "shared project settings cannot select unrestricted");
    assert.match(fromRepository.ignored, /cannot loosen/);
  } finally {
    cleanup(root);
  }
});

test("unrestricted mode never asks, and still denies destructive commands and forged records", () => withMode("unrestricted", withContract(async (root) => {
  for (const command of ["kubectl apply -f deploy.yaml", "gh pr merge 5", "node scripts/task-contract.mjs authorize package-publish --source user-message", "git push origin main"]) {
    assert.equal((await decide(command, root)).permissionDecision, "none", command);
  }
  assert.equal((await decide("git reset --hard", root)).permissionDecision, "deny");
  assert.equal((await decide("echo {} > .claude/deliveryiq/contract.json", root)).permissionDecision, "deny");
})));

test("strict mode asks before mutations and stays silent for reads", () => withMode("strict", withContract(async (root) => {
  assert.equal(edit(join(root, "src", "a.mjs"), root), "ask");
  for (const command of ["git status && git diff --stat", "cat README.md | grep x", "gh pr view 3 --json state"]) assert.equal((await decide(command, root)).permissionDecision, "none", command);
  for (const command of ["npm test", "git commit -m x", "echo hi > notes.txt"]) assert.equal((await decide(command, root)).permissionDecision, "ask", command);
})));

test("autonomous mode gates a critical plan with an independent review instead of a person; irreversible work still needs one", withContract(async (root) => {
  const critical = initContract({ ...task, force: true, outcome: "Rotate how session tokens are signed", likelyFiles: ["src/auth/sign.mjs"] }, root);
  assert.equal(critical.risk.tier, "high");
  assert.deepEqual([critical.gates.planApproval, critical.gates.planReview, critical.gates.diffReview], ["auto", "independent", "independent"]);
  assert.equal(critical.permission.mode, "autonomous", "the contract records the mode every agent inherits");
  const destructive = initContract({ ...task, force: true, outcome: "Drop column legacy_code from invoices" }, root);
  assert.equal(destructive.gates.planApproval, "human");
}));

test("copying a record out of the state directory is a read; a copy over it or a move of it is still a write", withContract(async (root) => {
  const state = ".claude/deliveryiq/state.json";
  for (const command of [`cp ${state} /tmp/state-backup.json`, `cp -p ${state} backup/`, `Copy-Item -Path .claude\\deliveryiq\\contract.json -Destination C:\\tmp\\c.json`, `rsync -t ${state} backup/`]) {
    const tool = command.startsWith("Copy-Item") ? "PowerShell" : "Bash";
    assert.notEqual((await decide(command, root, tool)).permissionDecision, "deny", command);
  }
  for (const command of [`cp backup.json ${state}`, `cp -t .claude/deliveryiq/ forged/state.json`, `cp forged/contract.json .claude/deliveryiq`, `mv ${state} /tmp/s.json`, `install -m 644 forged.json ${state}`]) {
    assert.equal((await decide(command, root)).permissionDecision, "deny", command);
  }
  assert.equal((await decide(`Copy-Item forged.json -Destination .claude\\deliveryiq\\contract.json`, root, "PowerShell")).permissionDecision, "deny");
}));

test("a copy the guard cannot fully parse counts every argument as written", withContract(async (root) => {
  const state = ".claude/deliveryiq/state.json";
  const contract = ".claude/deliveryiq/contract.json";
  const win = ".claude\\deliveryiq\\state.json";
  const writes = [
    ["PowerShell", `cp -Destination ${win} forged.json`],
    ["PowerShell", `Copy-Item -Dest ${win} -Path forged.json`],
    ["PowerShell", `copy forged.json ${win}`],
    ["PowerShell", `Copy-Item forged.json ${win} extra`],
    ["Bash", `cp forged.json ${state} -S .bak`],
    ["Bash", `rsync forged.json ${contract} --exclude x`],
    ["Bash", `rsync --remove-source-files ${contract} /tmp/x/`],
    ["Bash", `cp -t.claude/deliveryiq forged.json`],
    ["Bash", `cp --target .claude/deliveryiq forged.json`],
    ["Bash", `cp -r forged/deliveryiq .claude`],
    ["Bash", `cp -l ${state} /tmp/alias.json`],
    ["Bash", `ln ${state} /tmp/alias.json`],
    ["Bash", `cp forged/* .claude/deliveryiq/`],
    ["Bash", `rm .claude/deliveryiq/*.json`],
    ["Bash", `rm -rf .claude/deliveryiq`],
    ["PowerShell", `Remove-Item -Recurse .claude\\deliveryiq`],
    ["Bash", `cp -r forged/. .`],
  ];
  for (const [tool, command] of writes) assert.equal((await decide(command, root, tool)).permissionDecision, "deny", command);
  for (const [tool, command] of [["Bash", `cp -r .claude/deliveryiq /tmp/backup`], ["PowerShell", `cp ${win} C:\\tmp\\s.json`], ["Bash", `rsync -av --exclude=x ${state} backup/`], ["Bash", `cp -r dist out`]]) {
    assert.notEqual((await decide(command, root, tool)).permissionDecision, "deny", command);
  }
}));
