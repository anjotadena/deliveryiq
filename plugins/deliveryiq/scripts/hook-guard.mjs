#!/usr/bin/env node
// PreToolUse guard for Bash and PowerShell. One flow, one policy (lib/permission-policy.mjs):
//   1. denials, in every mode: destructive commands (including deleting .git), sending a credentials file to
//      another host, forged approval records, permission-control changes during a delivery, and file or Git
//      changes by an agent defined without Edit and Write;
//   2. asks, decided by the permission mode: recording an authorization grant, external actions the mode or
//      the task contract does not cover, and (strict mode only) any command that is not read-only.
// Everything else is silent, so Claude Code's own permission configuration decides. Every check looks at what
// the command runs, not at text it only carries (lib/command-intent.mjs). Most commands contain none of the
// words any check needs, so they exit before any parsing.

import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { classifyAction } from "./lib/action-policy.mjs";
import { PERMISSION_CONTROL, PROTECTED_RECORD, analyzeCommand, grantIntent, readOnly, writtenPaths } from "./lib/command-intent.mjs";
import { destructiveGuardDisabled, disabledGuards } from "./lib/guard-state.mjs";
import { envVar } from "./lib/paths.mjs";
import { authorizes, decide, repoRoot, resolveMode } from "./lib/permission-policy.mjs";

// A superset of every word the checks below match (quotes and escapes removed first). A command without any
// of them cannot be denied or asked about, except in strict mode.
const TRIGGERS = /git|\bgh\b|\brm\b|remove-item|\bdel\b|erase|drop|truncate|docker|kubectl|terraform|helm|pulumi|ansible|serverless|netlify|\bfly\b|vercel|\baz\b|aws|gcloud|deploy|publish|push|lerna|changeset|poetry|mvn|nuget|twine|cargo|\bgem\b|task-contract|claude-config|\.claude|managed-settings|curl|wget|invoke-|\biwr\b|\birm\b|psql|mysql|mariadb|mongosh|sqlcmd|redis-cli|pg_restore|migrat|db:|flyway|liquibase|seed|prod|\.env|id_(?:rsa|ed25519|ecdsa)|credential|npmrc|netrc|\.pem|printenv|env:|token|secret|password|api_?key|worktree|\brmdir\b|\brd\b|\.p12|\.pfx|\.pgpass|\.key\b|\bscp\b|\bnc\b|ncat|netcat|rsync|sftp|\bcp\b|\bcopy\b|copy-item|\bcpi\b/i;

const analysisOf = (command, analysis, shell) => analysis ?? analyzeCommand(command, { shell });

const BLOCKED_PATTERNS = [
  { pattern: /\bgit\s+reset\s+--hard\b/i, reason: "git reset --hard can destroy uncommitted work" },
  { pattern: /\bgit\s+clean\s+-[^\s]*f/i, reason: "git clean with force can delete untracked files" },
  { pattern: /\bgit\s+(?:checkout|restore)\s+(?:--\s+)?\.\s*(?:$|[;&|])/i, reason: "bulk checkout/restore can discard user changes" },
  { pattern: /\bgit\s+push\b[^\n]*(?:--force(?:-with-lease)?|\s-f(?:\s|$))/i, reason: "force-push requires an explicit manual operation" },
  { pattern: /\brm\s+-[^\s]*(?:r[^\s]*f|f[^\s]*r)\s+(?:\/|~|\.\.?|\$HOME)(?:\s|$)/i, reason: "broad recursive deletion is prohibited" },
  { pattern: /\bRemove-Item\b[^\n]*-(?:Recurse|r)\b[^\n]*-(?:Force|fo)\b[^\n]*(?:\\|\/|\$HOME|\$env:USERPROFILE)(?:\s|$)/i, reason: "broad recursive PowerShell deletion is prohibited" },
  { pattern: /\b(?:DROP\s+(?:DATABASE|SCHEMA)|TRUNCATE\s+TABLE)\b/i, reason: "destructive database operations require a separate approved runbook" },
  { pattern: /\bdocker\s+system\s+prune\b[^\n]*-a/i, reason: "global Docker pruning can remove unrelated data" },
  { pattern: /\bkubectl\s+delete\s+(?:namespace|ns)\b/i, reason: "namespace deletion is outside autonomous coding scope" },
  { pattern: /\bterraform\s+destroy\b/i, reason: "infrastructure destruction is outside autonomous coding scope" },
  { pattern: /\bgit\s+worktree\s+remove\b[^\n]*(?:--force|\s-f(?:\s|$))/i, reason: "a forced worktree removal discards its uncommitted work; use worktree.mjs cleanup, which keeps worktrees with unique work" },
];

// A recursive delete whose target is a repository's .git directory, or everything in the working directory.
const RECURSIVE_DELETE = { rm: (args) => args.some((arg) => /^-[a-z]*r/i.test(arg) || arg === "--recursive"), "remove-item": (args) => args.some((arg) => /^-r(?:ecurse)?$/i.test(arg)), rmdir: (args) => args.some((arg) => /^\/s$/i.test(arg)), rd: (args) => args.some((arg) => /^\/s$/i.test(arg)) };
const unquote = (word) => word.replace(/^['"]|['"]$/g, "").replace(/^-(?:Path|LiteralPath)[:=]/i, "");
function deletesRepository(parsed) {
  for (const { program, args } of parsed.commands) {
    if (!RECURSIVE_DELETE[program]?.(args)) continue;
    for (const target of args.filter((arg) => !/^-|^\/[a-z]$/i.test(arg)).map(unquote)) {
      const trimmed = target.replace(/[\\/]+$/, "");
      if (/(?:^|[\\/])\.git$/i.test(trimmed)) return `${target} is a repository's history; deleting it loses every unpushed commit and stash`;
      if (/^(?:\.[\\/])?\*$/.test(trimmed)) return `${target} deletes everything in the working directory`;
    }
  }
  return null;
}

// Sending a credentials file to another host is exfiltration, whatever the mode: there is no delivery step
// that needs it. `.env.example` and similar templates are not credentials.
const SECRET_FILE = /(?:^|[\s=@<'"\\/:])(?:\.env(?:\.(?!example\b|sample\b|template\b|dist\b|defaults?\b)[\w-]+)?|id_(?:rsa|ed25519|ecdsa)|\.npmrc|\.netrc|\.pgpass|credentials(?:\.json)?|[\w-]+\.(?:pem|p12|pfx|key))(?=$|[\s'"|;&)])/i;
const SENDER = /\b(?:curl|wget|Invoke-WebRequest|Invoke-RestMethod|iwr|irm|nc|ncat|netcat|scp|sftp|rsync|ftp)\b/i;
const LOCAL = /^(?:localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|0\.0\.0\.0|[a-z0-9-]+\.localhost)(?::\d+)?$/i;
function sendsSecret(executable) {
  if (!SENDER.test(executable) || !SECRET_FILE.test(executable)) return null;
  const hosts = [...executable.matchAll(/\bhttps?:\/\/([^\s/'"?#]+)/gi)].map((match) => match[1].replace(/^[^@]*@/, ""));
  const remoteCopy = /\b(?:scp|sftp|rsync)\b[^\n|;&]*\s[\w.-]+@?[\w.-]*:[^\s]*/i.test(executable) || /\b(?:nc|ncat|netcat)\b\s+(?!-l)[\w.-]+/i.test(executable);
  if (!remoteCopy && !hosts.some((host) => !LOCAL.test(host))) return null;
  return `this sends a credentials file (${executable.match(SECRET_FILE)[0].trim().replace(/^[=@<'"\\/:]/, "")}) to another host`;
}

// Synchronous on purpose: verification-registry.mjs vets every registered check command with it.
export function evaluateCommand(command, { analysis, shell } = {}) {
  if (destructiveGuardDisabled()) return { blocked: false, reason: null };
  const parsed = analysisOf(command, analysis, shell);
  const executable = parsed.executable;
  for (const entry of BLOCKED_PATTERNS) {
    if (entry.pattern.test(executable)) return { blocked: true, reason: entry.reason };
  }
  const repository = deletesRepository(parsed);
  if (repository) return { blocked: true, reason: repository };
  const secret = sendsSecret(executable);
  if (secret) return { blocked: true, reason: secret };
  return { blocked: false, reason: null };
}

// Agents defined without Edit and Write review, analyze or verify: their shell may run checks and the
// application, but never changes the repository's files or Git state, or acts outside it. Claude Code names a
// subagent in the hook payload (agent_type), plugin agents as `deliveryiq:<name>`. pr-engineer is not listed:
// it commits and pushes by design.
export const NO_EDIT_AGENTS = Object.freeze(["architect", "failure-analyst", "repo-analyzer", "requirements-challenger", "scaffold-architect", "scaffold-auditor", "security-reviewer", "staff-reviewer", "verification-engineer"]);
const GIT_MUTATES = new Set(["add", "am", "apply", "checkout", "cherry-pick", "clean", "commit", "merge", "mv", "pull", "push", "rebase", "reset", "restore", "revert", "rm", "stash", "switch", "tag", "update-ref", "update-index", "filter-branch", "notes", "replace", "gc", "prune", "submodule", "lfs"]);
const ANY_PATH = { path: /./, literal: /(['"])[^'"\s\x60]+\.\w+\1/g };
const SCRATCH = /^(?:\/dev\/null|nul|\$null|\/tmp\/|\/var\/tmp\/|\$\{?TMPDIR\}?|\$env:TEMP|\$env:TMP|%TEMP%|%TMP%)|[\\/](?:Temp|tmp)[\\/]|scratchpad/i;

export function noEditAgent(agentType) {
  if (typeof agentType !== "string") return null;
  const name = agentType.replace(/^deliveryiq:/i, "");
  return agentType.includes(":") && !/^deliveryiq:/i.test(agentType) ? null : NO_EDIT_AGENTS.includes(name) ? name : null;
}

/** Why a no-edit agent may not run this command, or null. */
export function evaluateAgentCommand(command, agentType, { analysis, shell } = {}) {
  const agent = noEditAgent(agentType);
  if (!agent || destructiveGuardDisabled()) return null;
  const parsed = analysisOf(command, analysis, shell);
  const written = writtenPaths(parsed, ANY_PATH).filter((path) => !path.startsWith("-") && !SCRATCH.test(path));
  if (written.length) return `${agent} is defined without Edit and Write, so its shell does not change files either (${written[0]}); report the change for the implementer instead`;
  for (const { program, args } of parsed.commands) {
    if (program !== "git") continue;
    const sub = args.find((arg) => !arg.startsWith("-"));
    if (GIT_MUTATES.has(sub) || (sub === "branch" && args.some((arg) => /^-(?:d|D|m|M|c|C|f)$|^--(?:delete|move|copy|force)/.test(arg))) || (sub === "worktree" && args.some((arg) => /^(?:add|remove|move|prune)$/.test(arg)))) {
      return `${agent} does not change Git state (git ${sub}); report what should change instead`;
    }
  }
  const external = classifyAction(parsed.executable).find((action) => action.category !== "credential-exposure");
  if (external) return `${agent} does not act outside the repository (${external.detail}); the delivery's PR step does that`;
  return null;
}

// Authorization and approval records are written only by the DeliveryIQ scripts: a direct write forges them.
// Claude Code permission settings and plugin hook wiring are the user's: an active delivery does not change them.
export async function evaluateRecords(command, { cwd = process.cwd(), analysis, shell } = {}) {
  if (destructiveGuardDisabled()) return { blocked: false, reason: null };
  const parsed = analysisOf(command, analysis, shell);
  const records = writtenPaths(parsed, PROTECTED_RECORD);
  if (records.length) return { blocked: true, reason: `${records[0]} is or holds an authorization record written only by the DeliveryIQ scripts; changing it directly would forge approval` };
  const controls = writtenPaths(parsed, PERMISSION_CONTROL);
  if (controls.length && (await contractOf(cwd)).active) {
    return { blocked: true, reason: `${controls[0]} holds Claude Code permission controls; an autonomous delivery does not change them, the user does` };
  }
  return { blocked: false, reason: null };
}

// The task contract every agent and subagent of this checkout (or its batch worktrees) shares.
async function contractOf(cwd) {
  try {
    const { findRoot, loadContract } = await import("./lib/task-store.mjs");
    const contract = loadContract(findRoot(cwd));
    return { contract, active: contract?.status === "active" };
  } catch (error) {
    return { contract: null, active: true, error }; // unreadable: assume a delivery is running, with no grants
  }
}

function currentBranch(cwd) {
  try {
    return execFileSync("git", ["symbolic-ref", "--short", "-q", "HEAD"], { cwd, encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

/** Compatibility: a push that lands on a default branch. The detection itself is classifyAction's. */
export function evaluatePush(command, { cwd = process.cwd(), branchOf = currentBranch, analysis, shell } = {}) {
  if (destructiveGuardDisabled() || envVar("ALLOW_DEFAULT_BRANCH_PUSH") === "1") return { ask: false, reason: null };
  const parsed = analysisOf(command, analysis, shell);
  const push = classifyAction(parsed.executable, { branchOf: (directory) => branchOf(resolve(cwd, directory ?? ".")) }).find((action) => action.category === "default-branch-push");
  return push ? { ask: true, reason: push.detail } : { ask: false, reason: null };
}

/**
 * Whether the command needs the person, under the permission mode. Never returns "allow": staying silent lets
 * Claude Code's own permission rules decide, so DeliveryIQ cannot widen them.
 */
export async function evaluateAuthorization(command, { cwd = process.cwd(), branchOf = currentBranch, analysis, shell, mode } = {}) {
  if (destructiveGuardDisabled()) return { ask: false, reason: null };
  const effective = mode ?? resolveMode(repoRoot(cwd)).mode;
  if (effective === "unrestricted") return { ask: false, reason: null };
  const parsed = analysisOf(command, analysis, shell);
  // A grant the agent records for itself is not the user's: only an actual invocation of a grant command asks.
  const grant = grantIntent(parsed);
  if (grant) {
    return {
      ask: true,
      reason: grant.certain
        ? `this command records an authorization grant (${grant.kind}); approve it only if you gave that authorization`
        : `this command runs ${grant.kind}, so it may record an authorization grant; approve it only if you gave that authorization`,
    };
  }
  let actions = classifyAction(parsed.executable, { branchOf: (directory) => branchOf(resolve(cwd, directory ?? ".")) });
  if (envVar("ALLOW_DEFAULT_BRANCH_PUSH") === "1") actions = actions.filter((action) => action.category !== "default-branch-push");
  const strictMutation = effective === "strict" && !readOnly(parsed);
  if (!actions.length && !strictMutation) return { ask: false, reason: null };
  // Actions the mode itself covers (commits, pushes, the PR in autonomous mode) never need the contract read.
  if (!strictMutation && actions.every((action) => authorizes(effective, null, action.category))) return { ask: false, reason: null };
  // The contract is read only when there is something to decide: most commands never pay for it.
  const { contract, active } = actions.some((action) => action.category !== "default-branch-push") || strictMutation ? await contractOf(cwd) : { contract: null, active: false };
  const decision = decide({ mode: effective, actions, contract, active });
  if (decision) return { ask: true, reason: decision.reason };
  if (strictMutation) return { ask: true, reason: "strict permission mode asks before any command that is not read-only" };
  return { ask: false, reason: null };
}

async function readStdin() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  return input;
}

const respond = (permissionDecision, permissionDecisionReason) => ({
  exitCode: 0,
  stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision, permissionDecisionReason } }),
});

export async function runHook(rawInput) {
  let payload;
  try {
    payload = JSON.parse(rawInput || "{}");
  } catch {
    return { exitCode: 0, stdout: "" };
  }
  const command = payload?.tool_input?.command ?? payload?.tool_input?.script ?? "";
  if (typeof command !== "string" || destructiveGuardDisabled()) return { exitCode: 0, stdout: "" };
  const cwd = typeof payload?.cwd === "string" ? payload.cwd : process.cwd();
  const { mode } = resolveMode(repoRoot(cwd));
  const agent = noEditAgent(payload?.agent_type);
  if (mode !== "strict" && !agent && !TRIGGERS.test(command.replace(/["'`\\^]/g, ""))) return { exitCode: 0, stdout: "" };

  const shell = payload?.tool_name === "PowerShell" ? "powershell" : "bash";
  const analysis = analyzeCommand(command, { shell });
  let denial = evaluateCommand(command, { analysis });
  if (!denial.blocked) denial = await evaluateRecords(command, { cwd, analysis });
  if (denial.blocked) return respond("deny", `DeliveryIQ blocked this command: ${denial.reason}. Preserve user data and choose a reversible alternative.`);
  const agentDenial = agent ? evaluateAgentCommand(command, agent, { analysis }) : null;
  if (agentDenial) return respond("deny", `DeliveryIQ blocked this command: ${agentDenial}.`);

  const authorization = await evaluateAuthorization(command, { cwd, analysis, mode });
  if (!authorization.ask) return { exitCode: 0, stdout: "" };
  return respond("ask", `DeliveryIQ (${mode} mode): ${authorization.reason}.`);
}

/** `hook-guard.mjs --status`: whether the guards are on and the permission mode, for doctor. Exit 1 when off. */
export function guardStatus(cwd = process.cwd()) {
  const off = disabledGuards();
  const { mode } = resolveMode(repoRoot(cwd));
  return { ok: off.length === 0, disabled: off, mode };
}

if (process.argv[1] && process.argv.includes("--status") && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const status = guardStatus();
  process.stdout.write(`${JSON.stringify(status)}\n`);
  if (!status.ok) process.stderr.write(`FAIL: ${status.disabled.map(({ variable }) => variable).join(", ")} switches a DeliveryIQ guard off; remove it from your settings or shell.\n`);
  process.exitCode = status.ok ? 0 : 1;
} else if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = await runHook(await readStdin());
  if (result.stdout) process.stdout.write(`${result.stdout}\n`);
  process.exitCode = result.exitCode;
}
