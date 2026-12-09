// Backward compatibility with the product's former name (Asterweave -> DeliveryIQ).
//
// Everything that has to keep working for existing installs lives here, so the rest of the code asks one small
// question instead of repeating a fallback: which environment variable, which repository adapter file, which user
// directory. The legacy names are READ-ONLY fallbacks; every new write uses the DeliveryIQ names. Nothing here moves
// or deletes user data.

import * as nodeFs from "node:fs";

export const BRAND_ENV_PREFIX = "DELIVERYIQ_";
export const LEGACY_ENV_PREFIX = "ASTERWEAVE_";

/** Repository adapter, relative to the repository root (always `/`-separated). */
export const ADAPTER_FILE = ".claude/deliveryiq.json";
export const LEGACY_ADAPTER_FILE = ".claude/asterweave.json";

export const LEGACY_APP_DIR_NAME = "asterweave";

/** Persisted identity strings of the old name that are still accepted when READ. */
export const LEGACY_CREDENTIAL_PLANE = "asterweave";
export const LEGACY_WORKTREE_CREATOR = "asterweave";

// Environment ---------------------------------------------------------------------------------------

/** `DELIVERYIQ_X` -> `ASTERWEAVE_X`; null for a name without the DeliveryIQ prefix. */
export function legacyEnvName(name) {
  return typeof name === "string" && name.startsWith(BRAND_ENV_PREFIX) ? `${LEGACY_ENV_PREFIX}${name.slice(BRAND_ENV_PREFIX.length)}` : null;
}

const filled = (value) => typeof value === "string" && value !== "";

/**
 * Value of the DeliveryIQ variable `name` (e.g. `DELIVERYIQ_RUN_ID`), falling back to its `ASTERWEAVE_*` twin. The new name
 * wins when both are set; an empty value counts as unset (so an empty new name does not hide a set legacy one).
 * @param {Record<string,string|undefined>|undefined|null} env
 * @param {string} name
 * @returns {string|undefined}
 */
export function envValue(env, name) {
  if (env === null || typeof env !== "object") return undefined;
  const current = env[name];
  if (filled(current)) return current;
  const legacyName = legacyEnvName(name);
  const legacy = legacyName === null ? undefined : env[legacyName];
  return filled(legacy) ? legacy : current;
}

/** Name (of the two) that is actually set and non-empty: the DeliveryIQ one first. `null` when neither is. */
export function envSource(env, name) {
  if (env === null || typeof env !== "object") return null;
  if (filled(env[name])) return name;
  const legacyName = legacyEnvName(name);
  return legacyName !== null && filled(env[legacyName]) ? legacyName : null;
}

// Repository adapter -------------------------------------------------------------------------------

const absent = (error) => error?.code === "ENOENT" || error?.code === "ENOTDIR";

function exists(file, fs) {
  try {
    fs.statSync(file);
    return true;
  } catch (error) {
    return !absent(error);
  }
}

/**
 * Which adapter file a repository uses: the DeliveryIQ file, or the legacy one only when the DeliveryIQ file does not
 * exist and the legacy one does. Anything but ENOENT/ENOTDIR counts as "exists" (the same notion as the trust hash).
 * @param {string} repoRoot
 * @param {{fs?: typeof nodeFs}} [options]
 * @returns {string} `ADAPTER_FILE` or `LEGACY_ADAPTER_FILE`
 */
export function adapterRelativePath(repoRoot, { fs = nodeFs } = {}) {
  const at = (relative) => [repoRoot, ...relative.split("/")].join("/");
  if (exists(at(ADAPTER_FILE), fs)) return ADAPTER_FILE;
  return exists(at(LEGACY_ADAPTER_FILE), fs) ? LEGACY_ADAPTER_FILE : ADAPTER_FILE;
}

/**
 * `extra` plus an `ASTERWEAVE_*` twin of every `DELIVERYIQ_*` entry, for environments handed to user-written programs
 * (repository hooks) that may still read the old names.
 * @param {Record<string,string>} extra
 */
export function withLegacyEnvTwins(extra) {
  const out = { ...extra };
  for (const [name, value] of Object.entries(extra)) {
    const legacyName = legacyEnvName(name);
    if (legacyName !== null && !(legacyName in out)) out[legacyName] = value;
  }
  return out;
}
