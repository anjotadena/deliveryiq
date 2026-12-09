// Ownership and authorization for changes DeliveryIQ proposes to a repository's own configuration.
//
// Who may grant what:
//   * The committed adapter (`integration.mode`) is repository content. It can only TIGHTEN: it sets the
//     most DeliveryIQ is allowed to do in this repository, never what the user has authorized.
//   * Authorization comes from the person, recorded locally in `<state>/authorization.json`. That file is
//     honoured only while Git ignores it and it names this exact repository, so a cloned or committed
//     copy cannot grant anything.
//   * Effective mode is the lower of the two. Scope is only ever what the local grant lists.
//
// Modes: integrate (default) writes nothing; enhance may create files and update DeliveryIQ-managed
// ones; optimize may also change user-owned configuration and remove it. Protected files (permission
// policy, credentials, personal and managed settings) are never modified in any mode.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

import { stateDir } from "./paths.mjs";

export const MODES = ["integrate", "enhance", "optimize"];
export const SCOPES = ["create", "managed", "user-owned", "remove"];
const MODE_SCOPES = { integrate: [], enhance: ["create", "managed"], optimize: ["create", "managed", "user-owned", "remove"] };
const PROTECTED = /(?:^|\/)(?:\.claude\/settings(?:\.local)?\.json|\.mcp\.json|CLAUDE\.local\.md|\.env(?:\..*)?|\.npmrc|\.netrc|managed-settings\.json)$|(?:^|\/)(?:credentials?|secrets?)(?:\.|\/)|\.(?:pem|key|p12|pfx)$/i;

const posix = (value) => value.split(sep).join("/");
const lower = (a, b) => (MODES.indexOf(a) <= MODES.indexOf(b) ? a : b);

function isIgnored(root, file) {
  try {
    execFileSync("git", ["check-ignore", "-q", file], { cwd: root, stdio: "ignore", timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}

function canonical(path) {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function authorizationFile(root) {
  return join(stateDir(root), "authorization.json");
}

/** The user's local grant, or `{ mode: "integrate", scope: [], reason }` when absent, tampered with, or committed. */
export function readGrant(rootInput) {
  const root = resolve(rootInput);
  const file = authorizationFile(root);
  const none = (reason) => ({ mode: "integrate", scope: [], honored: false, reason });
  if (!existsSync(file)) return none("no local authorization recorded");
  let value;
  try {
    value = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return none("authorization file is not valid JSON");
  }
  if (value.repository !== canonical(root)) return none("authorization names a different repository path (copied?)");
  let tracked = false;
  try {
    execFileSync("git", ["ls-files", "--error-unmatch", file], { cwd: root, stdio: "ignore", timeout: 5_000 });
    tracked = true;
  } catch {
    tracked = false;
  }
  if (tracked) return none("authorization file is committed to Git; a committed file cannot grant authority");
  const insideGit = existsSync(join(root, ".git"));
  if (insideGit && !isIgnored(root, file)) return none("authorization file is not ignored by Git; add .claude/deliveryiq/ to .gitignore first");
  const mode = MODES.includes(value.mode) ? value.mode : "integrate";
  const scope = (Array.isArray(value.scope) ? value.scope : []).filter((entry) => SCOPES.includes(entry));
  return { mode, scope, honored: true, grantedAt: value.grantedAt ?? null, reason: "local grant" };
}

/** Record the user's grant. Callers must only do this on the user's explicit instruction. */
export function writeGrant(rootInput, { mode, scope }) {
  const root = resolve(rootInput);
  if (!MODES.includes(mode)) throw new Error(`mode must be one of ${MODES.join(", ")}`);
  const unknown = scope.filter((entry) => !SCOPES.includes(entry));
  if (unknown.length) throw new Error(`unknown scope ${unknown.join(", ")}; valid: ${SCOPES.join(", ")}`);
  const file = authorizationFile(root);
  mkdirSync(dirname(file), { recursive: true });
  const record = { version: 1, repository: canonical(root), mode, scope: [...new Set(scope)], grantedAt: new Date().toISOString(), by: "user" };
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, file);
  const ignored = !existsSync(join(root, ".git")) || isIgnored(root, file);
  return { file, record, warning: ignored ? null : "The grant file is not ignored by Git, so it will not be honored until .claude/deliveryiq/ is in .gitignore." };
}

export function effectiveAuthority(rootInput, adapter) {
  const grant = readGrant(rootInput);
  // No declared ceiling means the repository does not restrict anything; the user's grant is then the only limit.
  const ceiling = MODES.includes(adapter?.integration?.mode) ? adapter.integration.mode : "optimize";
  const mode = lower(grant.mode, ceiling);
  const allowedByMode = new Set(MODE_SCOPES[mode]);
  return { mode, ceiling, scope: grant.scope.filter((entry) => allowedByMode.has(entry)), grant };
}

/** Classify a repository-relative target: protected | personal | transient | managed | user-owned (drifted managed files count as user-owned) | new. */
export function classifyTarget(rootInput, target, manifestArtifacts = new Map()) {
  const root = resolve(rootInput);
  const absolute = resolve(root, target);
  const rel = posix(relative(root, absolute));
  if (rel.startsWith("..") || resolve(absolute) === root) return { kind: "personal", path: absolute };
  if (PROTECTED.test(rel)) return { kind: "protected", path: rel };
  if (rel.startsWith(".claude/deliveryiq/") || rel.startsWith(".claude/asterweave/")) return { kind: "transient", path: rel };
  const owned = manifestArtifacts.get(rel);
  if (!existsSync(absolute)) return { kind: "new", path: rel };
  if (owned) {
    const current = createHash("sha256").update(readFileSync(absolute, "utf8")).digest("hex");
    return current === owned.sha256 ? { kind: "managed", path: rel } : { kind: "user-owned", path: rel, drifted: true };
  }
  return { kind: "user-owned", path: rel };
}

/**
 * Decide whether DeliveryIQ may perform `action` on `target`. Pure given the arguments.
 * @param {{ root: string, target: string, action: "create"|"modify"|"remove", authority: ReturnType<typeof effectiveAuthority>, classification: ReturnType<typeof classifyTarget> }} input
 */
export function authorize({ target, action, authority, classification }) {
  const { kind } = classification;
  const deny = (reason) => ({ allowed: false, kind, target, action, reason, mode: authority.mode });
  if (kind === "protected") return deny("permission policy, credentials and personal or managed settings are never modified by DeliveryIQ");
  if (kind === "personal") return deny("outside the repository: personal and managed configuration is never modified");
  if (kind === "transient") return { allowed: true, kind, target, action, reason: "DeliveryIQ's own gitignored workflow state", mode: authority.mode };
  const need = action === "remove" ? "remove" : kind === "new" ? "create" : kind === "managed" ? "managed" : "user-owned";
  if (action === "create" && kind !== "new") return deny("target already exists; creating over it would overwrite user content");
  if (action === "remove" && !authority.scope.includes("remove")) return deny(`removal needs the "remove" scope (mode ${authority.mode}, ceiling ${authority.ceiling}); ${authority.grant.reason}`);
  if (action === "remove" && kind !== "managed" && !authority.scope.includes("user-owned")) return deny('removing user-owned configuration also needs the "user-owned" scope');
  if (!authority.scope.includes(need)) return deny(`needs the "${need}" scope; effective mode ${authority.mode} (repository ceiling ${authority.ceiling}); ${authority.grant.reason}`);
  return { allowed: true, kind, target, action, reason: `authorized by local grant (${need})`, mode: authority.mode };
}

