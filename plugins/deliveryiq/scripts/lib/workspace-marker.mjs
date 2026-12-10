// Ownership marker of a DeliveryIQ-managed Git worktree. It lives in the worktree's private Git directory
// (`<repo>/.git/worktrees/<id>/`), so it is never committed, never shows as untracked, and repository content
// cannot forge it. Zero dependencies: hooks load this file on every edit.

import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

export const MARKER_FILE = "deliveryiq-workspace.json";

/** Comparable form of a path: resolved links, forward slashes, case-folded on Windows. */
export function canonical(path) {
  let value = resolve(path);
  // A path that does not exist (yet, or any more) still has existing parents, which may be links or Windows short
  // names (RUNNER~1); resolve the nearest one, or the same place would have two spellings.
  const missing = [];
  for (let current = value; ;) {
    try {
      value = join(realpathSync.native(current), ...missing);
      break;
    } catch {
      const parent = dirname(current);
      if (parent === current) break;
      missing.unshift(basename(current));
      current = parent;
    }
  }
  value = value.replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? value.toLowerCase() : value;
}

/** Nearest ancestor of `path` (which may not exist yet) that is the root of a Git checkout, else null. */
export function checkoutRoot(path) {
  let directory = resolve(path);
  for (;;) {
    if (existsSync(join(directory, ".git"))) return directory;
    const parent = dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

/** Private Git directory of a linked worktree; null for a main checkout or a non-repository. */
export function linkedGitDir(root) {
  try {
    const pointer = join(root, ".git");
    if (!statSync(pointer).isFile()) return null;
    const match = readFileSync(pointer, "utf8").match(/^gitdir:\s*(.+?)\s*$/m);
    return match ? resolve(root, match[1]) : null;
  } catch {
    return null;
  }
}

/** The marker of the managed worktree rooted at `root`, or null when DeliveryIQ does not own it. */
export function readMarker(root) {
  const directory = linkedGitDir(root);
  if (!directory) return null;
  try {
    const marker = JSON.parse(readFileSync(join(directory, MARKER_FILE), "utf8"));
    if (marker?.createdBy !== "deliveryiq" || typeof marker.stateRoot !== "string") return null;
    // A copied or moved Git directory must not carry ownership to another path.
    return canonical(marker.path) === canonical(root) ? marker : null;
  } catch {
    return null;
  }
}

/** The checkout that keeps the state of the managed worktree around `path`; `path` itself anywhere else. */
export function ownerRoot(path) {
  const checkout = checkoutRoot(path);
  const marker = checkout ? readMarker(checkout) : null;
  return marker && existsSync(marker.stateRoot) ? marker.stateRoot : path;
}

export function writeMarker(root, marker) {
  const directory = linkedGitDir(root);
  if (!directory) throw new Error(`${root} is not a linked Git worktree.`);
  const value = { version: 1, createdBy: "deliveryiq", ...marker, path: resolve(root) };
  writeFileSync(join(directory, MARKER_FILE), `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  return value;
}
