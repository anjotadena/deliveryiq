#!/usr/bin/env node

// Stop hook: the completion gate. When the model ends its turn claiming the task is done while the
// task contract's required checks are failing, stale, missing or unavailable, the stop is blocked and
// the model is sent back to repair them.
//
// It never runs a check itself (hooks must stay fast); it reads the registry's recorded results and
// compares them with the current code. Termination is guaranteed three ways, all configurable under
// `verification` in .claude/deliveryiq.json:
//   - maxRepairAttempts: total blocks per task (default 3);
//   - maxNoProgress: consecutive blocks with an unchanged code fingerprint (default 2);
//   - maxRepeatedFailures: consecutive blocks with the same failing signature (default 3).
// When a limit is hit, the hook writes a checkpoint, marks the contract blocked with the evidence, and lets
// the turn end. It does not rely on `stop_hook_active`; its counters live in the contract so they survive a
// restart. If the gate itself breaks it says so visibly and lets the turn end; it never reports success.
//
// Recovery: `task-contract.mjs unblock` resets the counters; DELIVERYIQ_NO_VERIFY_GATE=1 or
// `verification.gateOnStop: false` disables the hook.

import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { lastAssistantText } from "./hook-stop-gate.mjs";
import { join } from "node:path";
import { findRoot, limitsFor, loadContract, paths, readJson, updateContract } from "./lib/task-store.mjs";
import { emptyLoopState } from "./task-contract.mjs";
import { writeCheckpoint } from "./task-checkpoint.mjs";
import { codeFingerprint, evaluateGate } from "./verification-registry.mjs";

const scriptsDirectory = dirname(fileURLToPath(import.meta.url));

async function readStdin() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  return input;
}

export function endsWithQuestion(text) {
  return typeof text === "string" && /\?$/.test(text.replace(/[\s*_`)\]"'>]+$/, ""));
}

// A completion claim is the model saying the work is finished or passing. Mid-run notes ("looking at
// the parser") are not claims, so a stop in the middle of exploration is not trapped by this hook.
export function claimsCompletion(text) {
  if (typeof text !== "string") return false;
  const prose = text.replace(/```[\s\S]*?```/g, " ");
  return /\b(?:done|complete[ds]?|finished|implemented|fixed|resolved|delivered|shipped|all (?:tests|checks) (?:pass|are passing|passed)|(?:tests|checks|build) (?:pass|passes|passed|are passing|is passing)|ready (?:for|to)|ready for review|wrapped up)\b/i.test(prose);
}

const script = (name) => `node "${resolve(scriptsDirectory, name)}"`;

export function evaluateVerifyStop(payload, cwd = process.cwd(), { env = process.env } = {}) {
  const root = findRoot(resolve(payload?.cwd || cwd));
  if (!existsSync(paths(root).contract)) return null;
  const limits = limitsFor(root, env);
  if (!limits.gateOnStop) return null;
  const contract = loadContract(root);
  if (!contract || contract.status !== "active") return null;

  const message = typeof payload?.last_assistant_message === "string" ? payload.last_assistant_message : lastAssistantText(payload?.transcript_path);
  if (endsWithQuestion(message) || !claimsCompletion(message)) return null;

  // Judge only claims about work that exists: not before implementation, not at a human approval point,
  // not while the graph is paused or blocked, and not while no code has changed since the contract began.
  let graph = null;
  try {
    graph = readJson(join(paths(root).dir, "state.json"), null);
  } catch {
    graph = null;
  }
  if (graph) {
    if (graph.status !== "active") return null;
    if (["intake", "analyze", "challenge", "plan", "approve"].includes(graph.currentNode)) return null;
  }
  if (contract.baselineFingerprint) {
    let unchanged = false;
    try {
      unchanged = codeFingerprint(root).fingerprint === contract.baselineFingerprint;
    } catch {
      unchanged = false;
    }
    if (unchanged) return null;
  }

  const gate = evaluateGate(root, { env });
  if (gate.verdict === "error") {
    return {
      systemMessage: `DeliveryIQ: the verification gate could not run (${gate.error}). Completion is NOT verified. Fix the gate (see ${script("verification-registry.mjs")} gate) before reporting this task as done.`,
    };
  }
  if (gate.completionAllowed) {
    if (contract.loop.repairBlocks || contract.loop.noProgress || contract.loop.repeatedFailures) {
      updateContract(root, (current) => {
        current.loop = emptyLoopState();
      }, { type: "gate.cleared" });
    }
    return null;
  }

  const fingerprint = codeFingerprint(root).fingerprint;
  const outcome = updateContract(root, (current) => {
    const loop = { ...emptyLoopState(), ...current.loop };
    const sameCode = loop.lastFingerprint === fingerprint;
    const sameFailure = loop.lastSignature === gate.signature;
    const noProgress = loop.repairBlocks > 0 && sameCode ? loop.noProgress + 1 : sameCode ? loop.noProgress : 0;
    const repeated = loop.repairBlocks > 0 && sameFailure ? loop.repeatedFailures + 1 : 1;
    const exhausted =
      loop.repairBlocks >= limits.maxRepairAttempts
        ? `${loop.repairBlocks} repair attempts were used (limit ${limits.maxRepairAttempts})`
        : noProgress >= limits.maxNoProgress
          ? `${noProgress} consecutive completion claims with no code change (limit ${limits.maxNoProgress})`
          : repeated >= limits.maxRepeatedFailures
            ? `the same verification failure repeated ${repeated} times (limit ${limits.maxRepeatedFailures})`
            : null;
    if (exhausted) {
      current.status = "blocked";
      current.blocker = { reason: `Verification still failing and the repair loop is exhausted: ${exhausted}. ${gate.reasons.slice(0, 3).join("; ")}`, at: new Date().toISOString() };
      current.loop = { ...loop, noProgress, repeatedFailures: repeated };
      return { exhausted, blocks: loop.repairBlocks };
    }
    current.loop = { repairBlocks: loop.repairBlocks + 1, noProgress, repeatedFailures: repeated, lastFingerprint: fingerprint, lastSignature: gate.signature };
    return { exhausted: null, blocks: loop.repairBlocks + 1 };
  }, (current, result) => ({ type: result.exhausted ? "gate.exhausted" : "gate.blocked", signature: gate.signature, blocks: result.blocks })).result;

  if (outcome.exhausted) {
    let saved = "";
    try {
      writeCheckpoint(root, { reason: "loop-limit", blockers: gate.reasons.slice(0, 3) });
      saved = ` A checkpoint was saved (${paths(root).checkpoint}).`;
    } catch (error) {
      saved = ` The checkpoint could not be written (${error.message}).`;
    }
    return {
      systemMessage: `DeliveryIQ stopped the repair loop: ${outcome.exhausted}. The task is marked blocked with this evidence:\n- ${gate.reasons.slice(0, 5).join("\n- ")}\n${saved} Recover with \`${script("task-contract.mjs")} unblock\` after fixing the cause, or continue in a fresh session from the checkpoint.`,
    };
  }
  return {
    decision: "block",
    reason: [
      `DeliveryIQ completion gate (${outcome.blocks}/${limits.maxRepairAttempts}): the task contract is not verified, so it is not done.`,
      ...gate.reasons.slice(0, 8).map((reason) => `- ${reason}`),
      `Run the checks: ${script("verification-registry.mjs")} run --required`,
      "Fix root causes; do not skip, weaken or suppress a check. If something genuinely cannot be verified, say so plainly and record it with task-contract.mjs block --reason, or accept a degraded result with task-contract.mjs accept-degraded --reason.",
    ].join("\n"),
    systemMessage: `DeliveryIQ: completion claim blocked: required verification is not passing (${outcome.blocks}/${limits.maxRepairAttempts}).`,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let payload = {};
  try {
    payload = JSON.parse((await readStdin()) || "{}");
  } catch {
    payload = {};
  }
  try {
    const output = evaluateVerifyStop(payload);
    if (output) process.stdout.write(`${JSON.stringify(output)}\n`);
  } catch (error) {
    // Visible, not silent: a broken gate must never read as a passing one. It does not trap the session.
    process.stdout.write(`${JSON.stringify({ systemMessage: `DeliveryIQ: the verification gate crashed (${error.message}). Completion is NOT verified.` })}\n`);
  }
}
