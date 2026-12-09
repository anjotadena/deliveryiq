// User directory resolution. Everything is injectable so tests can exercise every platform
// from any host: platform selects win32 vs posix path semantics, not the host's.

import * as nodeFs from "node:fs";
import { homedir as osHomedir } from "node:os";
import path from "node:path";
import { envValue, LEGACY_APP_DIR_NAME } from "./legacy.mjs";

export const APP_DIR_NAME = "deliveryiq";

/** The platform default user directory for the app directory `name` (no override, no legacy fallback). */
function platformDir(name, { env, platform, homedir }) {
  const p = platform === "win32" ? path.win32 : path.posix;
  if (platform === "win32") {
    const base = env.APPDATA && p.isAbsolute(env.APPDATA) ? env.APPDATA : p.join(homedir(), "AppData", "Roaming");
    return p.join(base, name);
  }
  if (platform === "darwin") return p.join(homedir(), "Library", "Application Support", name);
  const xdg = env.XDG_CONFIG_HOME && p.isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : p.join(homedir(), ".config");
  return p.join(xdg, name);
}

function isDirectory(dir, fs) {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The platform default directories without the DELIVERYIQ_CONFIG_DIR override: `[deliveryiq, legacy asterweave]`.
 * Callers that PROTECT the user directory (the shell guard) cover both, so creating the new one cannot redirect the
 * CLI to an unprotected store.
 * @param {{env?: Record<string,string|undefined>, platform?: string, homedir?: () => string}} [options]
 * @returns {string[]}
 */
export function userDirCandidates({ env = process.env, platform = process.platform, homedir = osHomedir } = {}) {
  return [platformDir(APP_DIR_NAME, { env, platform, homedir }), platformDir(LEGACY_APP_DIR_NAME, { env, platform, homedir })];
}

/**
 * Directory holding config.json, credentials.json and trust.json.
 *
 * Order: DELIVERYIQ_CONFIG_DIR, else the legacy ASTERWEAVE_CONFIG_DIR (must be absolute, else ignored) → platform default:
 * win32 `%APPDATA%\deliveryiq` (falls back to `<home>\AppData\Roaming`), darwin
 * `~/Library/Application Support/deliveryiq`, others `$XDG_CONFIG_HOME/deliveryiq`
 * (absolute only) else `~/.config/deliveryiq`.
 *
 * Existing Asterweave installs: when the `deliveryiq` default directory does not exist but the legacy `asterweave` one
 * does, the legacy directory is used in place (read and written there; nothing is moved or copied).
 *
 * @param {{env?: Record<string,string|undefined>, platform?: string, homedir?: () => string, fs?: typeof nodeFs}} [options]
 * @returns {string}
 */
export function resolveUserDir({ env = process.env, platform = process.platform, homedir = osHomedir, fs = nodeFs } = {}) {
  const p = platform === "win32" ? path.win32 : path.posix;
  const override = envValue(env, "DELIVERYIQ_CONFIG_DIR");
  if (override && p.isAbsolute(override)) return p.normalize(override);
  const [current, legacy] = userDirCandidates({ env, platform, homedir });
  if (!isDirectory(current, fs) && isDirectory(legacy, fs)) return legacy;
  return current;
}

/** Files inside the user directory. */
export const USER_FILES = Object.freeze({
  config: "config.json",
  credentials: "credentials.json",
  trust: "trust.json",
  repo: "repo.json",
});

/** Directory (inside the user directory) holding run state: `runs/<repoDir>/<runId>/`. */
export const RUNS_DIR_NAME = "runs";

/**
 * Absolute path of the directory that holds every run (`<userDir>/runs`). Separate from USER_FILES
 * because it is a directory, not a file.
 * @param {Parameters<typeof resolveUserDir>[0]} [options]
 */
export function runsDir(options) {
  const platform = options?.platform ?? process.platform;
  return (platform === "win32" ? path.win32 : path.posix).join(resolveUserDir(options), RUNS_DIR_NAME);
}

/**
 * Absolute path of a named user file (`config`, `credentials`, `trust`, `repo`).
 * @param {keyof typeof USER_FILES} name
 * @param {Parameters<typeof resolveUserDir>[0]} [options]
 */
export function userFilePath(name, options) {
  const file = USER_FILES[name];
  if (!file) throw new Error(`Unknown user file '${name}'.`);
  const platform = options?.platform ?? process.platform;
  return (platform === "win32" ? path.win32 : path.posix).join(resolveUserDir(options), file);
}
