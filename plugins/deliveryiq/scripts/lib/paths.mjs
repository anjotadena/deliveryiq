// Single source of truth for where DeliveryIQ keeps workflow state and its repository adapter,
// and for reading environment switches. Zero dependencies, Node 18+.
//
// DeliveryIQ was released as Asterweave. A repository that still has the legacy `.claude/asterweave/`
// state directory or `.claude/asterweave.json` adapter keeps working: the legacy location is used
// until `migrate.mjs` moves it, so an in-flight delivery is never split across two directories.

import { existsSync } from "node:fs";
import { join } from "node:path";

export const STATE_DIR = "deliveryiq";
export const LEGACY_STATE_DIR = "asterweave";
export const ADAPTER_FILE = "deliveryiq.json";
export const LEGACY_ADAPTER_FILE = "asterweave.json";

/** Absolute state directory: the new one, else the legacy one when only it exists. */
export function stateDir(root) {
  const current = join(root, ".claude", STATE_DIR);
  if (existsSync(current)) return current;
  const legacy = join(root, ".claude", LEGACY_STATE_DIR);
  return existsSync(legacy) ? legacy : current;
}

/** Absolute adapter path: the new one, else the legacy one when only it exists. */
export function adapterFile(root) {
  const current = join(root, ".claude", ADAPTER_FILE);
  if (existsSync(current)) return current;
  const legacy = join(root, ".claude", LEGACY_ADAPTER_FILE);
  return existsSync(legacy) ? legacy : current;
}

/** True when the repository still uses the Asterweave-era locations (migration is available). */
export function legacyLayout(root) {
  const legacyState = existsSync(join(root, ".claude", LEGACY_STATE_DIR));
  const legacyAdapter = existsSync(join(root, ".claude", LEGACY_ADAPTER_FILE));
  return {
    legacyState: legacyState && !existsSync(join(root, ".claude", STATE_DIR)),
    legacyAdapter: legacyAdapter && !existsSync(join(root, ".claude", ADAPTER_FILE)),
  };
}

/** Read DELIVERYIQ_<name>, falling back to the legacy ASTERWEAVE_<name>. */
export function envVar(name, source = process.env) {
  return source[`DELIVERYIQ_${name}`] ?? source[`ASTERWEAVE_${name}`];
}
