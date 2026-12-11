import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";

import { evaluateWrite } from "../scripts/completion-guard.mjs";
import { runHook } from "../scripts/hook-guard.mjs";
import { analyzeCommand, grantIntent } from "../scripts/lib/command-intent.mjs";
import { initContract } from "../scripts/task-contract.mjs";
import { cleanup, makeRepo } from "./task-fixture.mjs";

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
  assert.equal((await decide(`gh pr create --title docs --body "$(cat <<'EOF'\nExplains task-contract.mjs authorize and --auto-pr.\nEOF\n)"`, root, "Bash")).permissionDecision, "ask", "opening a PR is still an external action the contract did not authorize");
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
