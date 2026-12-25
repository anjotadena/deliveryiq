// Whether DeliveryIQ's PreToolUse guards are switched off by the environment, and the warning that says so.
// The switches exist for the plugin's own test suite. Set in a user's settings they turn the guards off for
// every session, so the state is reported at session start, by `hook-guard.mjs --status` (doctor), and it
// stops a high-risk plan from being approved without a person.

import { envVar } from "./paths.mjs";

const SWITCHES = Object.freeze([
  { name: "DISABLE_DESTRUCTIVE_GUARD", guard: "destructive-command guard" },
  { name: "DISABLE_OWNERSHIP_GUARD", guard: "workstream ownership guard" },
]);

/** The guards the environment switches off, with the variable that does it (DELIVERYIQ_ or legacy ASTERWEAVE_). */
export function disabledGuards(source = process.env) {
  return SWITCHES.filter(({ name }) => envVar(name, source) === "1").map(({ name, guard }) => ({
    guard,
    variable: source[`DELIVERYIQ_${name}`] === "1" ? `DELIVERYIQ_${name}` : `ASTERWEAVE_${name}`,
  }));
}

export const destructiveGuardDisabled = (source = process.env) => envVar("DISABLE_DESTRUCTIVE_GUARD", source) === "1";

/** One warning line, or null when every guard is on. */
export function guardWarning(source = process.env) {
  const off = disabledGuards(source);
  if (!off.length) return null;
  const names = off.map(({ guard, variable }) => `the ${guard} (${variable}=1)`).join(" and ");
  return `DeliveryIQ: ${names} ${off.length > 1 ? "are" : "is"} switched off for this session. Destructive commands are not blocked. The variable exists for the plugin's own tests; remove it from your settings or shell to turn the guard back on.`;
}
