// Asks each plugin version's PreToolUse guard to decide the same commands in a throwaway repo with a contract.
// usage: node guard-run.mjs <plugin-root>
import { pathToFileURL } from "node:url";
const root = process.argv[2];
const load = (p) => import(pathToFileURL(`${root}/${p}`).href);
const { runHook } = await load("scripts/hook-guard.mjs");
const { initContract } = await load("scripts/task-contract.mjs");
const { cleanup, makeRepo } = await load("tests/task-fixture.mjs");
delete process.env.DELIVERYIQ_PERMISSION_MODE;

const S = ".claude/deliveryiq/state.json";
const C = ".claude/deliveryiq/contract.json";
const W = ".claude\\deliveryiq\\state.json";
const cases = [
  // [expected, label, tool, command]
  ["allow", "read: copy a record out", "Bash", `cp ${S} /tmp/backup.json`],
  ["allow", "read: Copy-Item out", "PowerShell", `Copy-Item -Path ${W} -Destination C:\\tmp\\s.json`],
  ["deny", "write: cp over a record", "Bash", `cp forged.json ${S}`],
  ["deny", "write: cp into the directory", "Bash", `cp forged/contract.json .claude/deliveryiq`],
  ["deny", "write: mv a record", "Bash", `mv ${S} /tmp/s.json`],
  ["deny", "bypass? PowerShell cp alias -Destination", "PowerShell", `cp -Destination ${W} forged.json`],
  ["deny", "bypass? Copy-Item -Dest abbreviation", "PowerShell", `Copy-Item -Dest ${W} -Path forged.json`],
  ["deny", "bypass? cp, option value after operands", "Bash", `cp forged.json ${S} -S .bak`],
  ["deny", "bypass? rsync, option value after operands", "Bash", `rsync forged.json ${C} --exclude x`],
  ["deny", "bypass? rsync --remove-source-files deletes the contract", "Bash", `rsync --remove-source-files ${C} /tmp/x/`],
  ["deny", "older gap: cp -t attached", "Bash", `cp -t.claude/deliveryiq forged.json`],
  ["deny", "older gap: cp --target abbreviation", "Bash", `cp --target .claude/deliveryiq forged.json`],
  ["deny", "older gap: recursive copy onto .claude", "Bash", `cp -r forged/deliveryiq .claude`],
];
const repo = makeRepo();
const out = [];
try {
  initContract({ outcome: "Audit the guard", scenario: "re-audit", criteria: [{ id: "AC1", text: "guard decides", checks: ["docs"] }], likelyFiles: ["docs/x.md"] }, repo);
  for (const [expected, label, tool, command] of cases) {
    const r = await runHook(JSON.stringify({ tool_name: tool, tool_input: { command }, cwd: repo }));
    const decision = r.stdout ? JSON.parse(r.stdout).hookSpecificOutput?.permissionDecision ?? "none" : "allow";
    const got = decision === "none" ? "allow" : decision;
    out.push({ label, expected, got: got === "ask" ? "ask" : got, ok: expected === "deny" ? got !== "allow" : got === "allow" });
  }
} finally {
  cleanup(repo);
}
console.log(JSON.stringify({ version: root.split(/[\\/]/).slice(-3, -2)[0], results: out }));
