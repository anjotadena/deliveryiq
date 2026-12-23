// The one place DeliveryIQ decides whether an action needs a person. Pure decisions plus a cheap, bounded mode
// lookup (two small file reads, no git, no network), shared by the PreToolUse hooks and the scripts.
//
// Modes, least to most strict:
//   unrestricted  explicit user opt-in: DeliveryIQ never asks. Its denials (destructive commands, forged
//                 approval records) and Claude Code's own permission rules still apply.
//   autonomous    default. Routine delivery runs without DeliveryIQ prompts: commits, feature-branch pushes,
//                 opening and updating the PR, updating the linked work item. DeliveryIQ asks only for what
//                 lands outside the task: default-branch pushes, merges, deploys, production data, credential
//                 exposure, publishing, other outbound sends, and recording an authorization grant.
//   supervised    also asks for pushes, PR and work-item changes, publishing and sends unless the user granted
//                 them in the task contract. Local commits are routine.
//   strict        asks before every mutation: file writes, commands that are not read-only, and every external
//                 action the user has not granted.
//
// Who sets it: the user, with DELIVERYIQ_PERMISSION_MODE (user settings `env`, or the shell). A repository may
// only tighten it (`autonomy.permissionMode` in its adapter); a committed `.claude/settings.json` cannot select
// `unrestricted`. "Allowed" here never means "allow": DeliveryIQ then stays silent and Claude Code's own
// permission configuration decides.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { adapterFile, envVar } from "./paths.mjs";

export const MODES = Object.freeze(["unrestricted", "autonomous", "supervised", "strict"]);
export const DEFAULT_MODE = "autonomous";
const strictness = (mode) => MODES.indexOf(mode);
// `auto` (Claude Code's own name for its autonomous mode) means `autonomous`.
const alias = (mode) => (mode === "auto" ? "autonomous" : mode);

// Actions each mode treats as part of an authorized delivery: no grant and no prompt needed.
const ROUTINE = Object.freeze({
  autonomous: new Set(["local-commit", "branch-push", "pr-open", "pr-update", "work-item-update"]),
  supervised: new Set(["local-commit"]),
  strict: new Set(),
});
// Never covered by a mode or a contract: the person approves each occurrence.
export const ALWAYS_ASK = Object.freeze(["default-branch-push", "pr-merge", "deploy", "production-data", "credential-exposure"]);

/** The nearest directory holding .git (a checkout or worktree), else the start directory. */
export function repoRoot(cwd = process.cwd()) {
  let directory = resolve(cwd);
  for (;;) {
    if (existsSync(join(directory, ".git"))) return directory;
    const parent = dirname(directory);
    if (parent === directory) return resolve(cwd);
    directory = parent;
  }
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * The effective mode for a repository: the user's choice, tightened by the repository adapter.
 * @returns {{ mode: string, source: string, ignored?: string }}
 */
export function resolveMode(root = repoRoot(), env = process.env) {
  let mode = DEFAULT_MODE;
  let source = "default";
  let ignored;
  const requested = alias(envVar("PERMISSION_MODE", env)?.trim().toLowerCase());
  if (requested) {
    if (!MODES.includes(requested)) ignored = `unknown permission mode "${requested}"`;
    else if (requested === "unrestricted" && /DELIVERYIQ_PERMISSION_MODE|ASTERWEAVE_PERMISSION_MODE/.test(readJsonText(join(root, ".claude", "settings.json")))) {
      // Shared project settings are repository content: they may not loosen anything.
      ignored = "unrestricted is set in the repository's shared .claude/settings.json, which cannot loosen permissions";
    } else {
      mode = requested;
      source = "user (DELIVERYIQ_PERMISSION_MODE)";
    }
  }
  const repository = alias(readJson(adapterFile(root))?.autonomy?.permissionMode);
  if (typeof repository === "string" && MODES.includes(repository) && repository !== "unrestricted" && strictness(repository) > strictness(mode)) {
    mode = repository;
    source = "repository adapter (autonomy.permissionMode)";
  }
  return ignored ? { mode, source, ignored } : { mode, source };
}

function readJsonText(file) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

const granted = (contract, category) =>
  Array.isArray(contract?.authorizedActions) && contract.authorizedActions.some((grant) => grant.action === category && ["user-invocation", "user-message"].includes(grant.source));

/** Whether an external action is covered without asking: by the mode, or by a user grant in the contract. */
export function authorizes(mode, contract, category) {
  if (mode === "unrestricted") return true;
  if (ALWAYS_ASK.includes(category)) return false;
  return ROUTINE[mode]?.has(category) || granted(contract, category);
}

/**
 * Decide external actions. Returns null (stay silent) or the first reason to ask.
 * Without an active contract DeliveryIQ is not delivering: only a default-branch push, reading credentials
 * (and, in strict mode, anything) is its concern; everything else is left to Claude Code.
 * @param {{ mode: string, actions: {category: string, detail: string}[], contract?: object|null, active: boolean }} input
 */
export function decide({ mode, actions, contract = null, active }) {
  if (mode === "unrestricted") return null;
  for (const { category, detail } of actions) {
    // Pushing to the default branch and reading credentials matter in every session, delivering or not.
    const relevant = active || mode === "strict" || category === "default-branch-push" || category === "credential-exposure";
    if (!relevant || authorizes(mode, contract, category)) continue;
    if (category === "default-branch-push") {
      return { category, reason: `${detail}. DeliveryIQ lands work through /deliveryiq:submit-pr and CI; approve only if you asked for a direct push` };
    }
    if (ALWAYS_ASK.includes(category)) {
      return { category, reason: `${detail} (${category}) is outside an autonomous delivery in every mode; approve it only if you want it now` };
    }
    return {
      category,
      reason: `${detail} (${category}) is not covered in ${mode} mode; approve it, grant it for the task with task-contract.mjs authorize ${category} --source user-message, or use autonomous mode`,
    };
  }
  return null;
}

/** Whether a plan needs a person: irreversible work and the repository's `planApproval: human` always do. */
export function planNeedsPerson(mode, { high, irreversible, adapterHuman, standingPlanApproval }) {
  if (adapterHuman || irreversible) return true;
  if (mode === "strict") return true;
  if (mode === "supervised") return high && !standingPlanApproval;
  return false; // autonomous, unrestricted: an independent plan review gates high risk instead of a person
}
