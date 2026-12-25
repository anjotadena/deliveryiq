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
//
// Fail closed, bounded: the evaluation runs in a child process with a time budget below the hook timeout
// (`verification.stopGateBudgetSeconds`, default 25, under the 30-second hook timeout). When it cannot finish in time the completion claim is
// blocked as unverified, counted against the same repair limit, so a slow gate can never wave a claim through
// and can never trap the session either. A turn that only waits for a tracked verification run or heavy job
// is not judged: waiting is not completion, and a running job never counts as passing.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { lastAssistantText } from "./hook-stop-gate.mjs";
import { join } from "node:path";
import { heavyJobRunning } from "./lib/heavy-lock.mjs";
import { codeRoot, findRoot, limitsFor, loadConfig, loadContract, paths, readJson, updateContract } from "./lib/task-store.mjs";
import { emptyLoopState } from "./task-contract.mjs";
import { NODE_ORDER } from "./graph-state.mjs";
import { writeCheckpoint } from "./task-checkpoint.mjs";
import { activeRun, codeFingerprint, evaluateGate } from "./verification-registry.mjs";

const scriptsDirectory = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_BUDGET_SECONDS = 25;

// "Waiting for the checks", "running in the background", "will report when it finishes": the turn yields
// until a job ends. That is not a completion claim, whatever other words it contains.
export function yieldsWhileWaiting(text) {
  if (typeof text !== "string") return false;
  const prose = text.replace(/```[\s\S]*?```/g, " ");
  return /\b(?:waiting (?:for|on|until)|still running|(?:is|are) running|running in the background|in the background|will (?:report|check back|continue|follow up) (?:when|once|after)|once (?:it|they|the [\w-]+(?: [\w-]+)?) (?:finish|finishes|complete|completes|end|ends)|when (?:it|they|the [\w-]+(?: [\w-]+)?) (?:finish|finishes|complete|completes))\b/i.test(prose);
}

/** A tracked verification run or a heavy job of this repository is in progress. */
export function trackedJobRunning(root) {
  try {
    if (activeRun(root)) return true;
    let code = root;
    try {
      code = codeRoot(root);
    } catch {
      code = root;
    }
    return heavyJobRunning(code) || (code !== root && heavyJobRunning(root));
  } catch {
    return false;
  }
}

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

// The gate stage a completion claim is judged at: the graph's own. Before submit-pr a claim is about the current
// head (per-head); the broad final gate is owed only from submit-pr on. Without a graph the contract's final gate applies.
export function gateStage(graph) {
  if (!graph || graph.status !== "active") return "final";
  const index = NODE_ORDER.indexOf(graph.currentNode);
  return index >= 0 && index < NODE_ORDER.indexOf("submit-pr") ? "per-head" : "final";
}

export function evaluateVerifyStop(payload, cwd = process.cwd(), { env = process.env } = {}) {
  const root = findRoot(resolve(payload?.cwd || cwd));
  if (!existsSync(paths(root).contract)) return null;
  const limits = limitsFor(root, env);
  if (!limits.gateOnStop) return null;
  const contract = loadContract(root);
  if (!contract || contract.status !== "active") return null;

  const message = typeof payload?.last_assistant_message === "string" ? payload.last_assistant_message : lastAssistantText(payload?.transcript_path);
  if (endsWithQuestion(message) || !claimsCompletion(message) || yieldsWhileWaiting(message)) return null;
  // A claim made while its proof is still being produced cannot be judged yet. Blocking would only make the
  // model poll; the turn may end, visibly unverified, and the next claim is judged once the run is over.
  if (trackedJobRunning(root)) {
    return { systemMessage: "DeliveryIQ: a verification run or heavy job of this task is still in progress, so completion is NOT verified yet. It will be judged after the run ends." };
  }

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
  let current = null;
  try {
    current = codeFingerprint(root);
  } catch {
    current = null; // the gate reports its own error below
  }
  if (contract.baselineFingerprint && current?.fingerprint === contract.baselineFingerprint) return null;

  const stage = gateStage(graph);
  const gate = evaluateGate(root, { env, stage, ...(current ? { current } : {}) });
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

  const fingerprint = current?.fingerprint ?? gate.fingerprint ?? null;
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
      `Run what is missing or stale (fresh passing results are reused, not re-run): ${script("verification-registry.mjs")} run --required${stage === "final" ? " --final" : ""}`,
      "Fix root causes; do not skip, weaken or suppress a check. If something genuinely cannot be verified, say so plainly and record it with task-contract.mjs block --reason, or accept a degraded result with task-contract.mjs accept-degraded --reason.",
    ].join("\n"),
    systemMessage: `DeliveryIQ: completion claim blocked: required verification is not passing (${outcome.blocks}/${limits.maxRepairAttempts}).`,
  };
}

// Cheap filters that decide whether a stop needs judging at all, before any Git or registry work.
export function needsJudging(payload, cwd = process.cwd(), { env = process.env } = {}) {
  const root = findRoot(resolve(payload?.cwd || cwd));
  if (!existsSync(paths(root).contract)) return null;
  const limits = limitsFor(root, env);
  if (!limits.gateOnStop) return null;
  const contract = loadContract(root);
  if (!contract || contract.status !== "active") return null;
  const message = typeof payload?.last_assistant_message === "string" ? payload.last_assistant_message : lastAssistantText(payload?.transcript_path);
  if (endsWithQuestion(message) || !claimsCompletion(message) || yieldsWhileWaiting(message)) return null;
  return { root, limits };
}

/** The evaluation did not finish within its budget: block the unverified claim, bounded by the repair limit. */
export function failClosed(root, limits, why) {
  const outcome = updateContract(root, (current) => {
    const loop = { ...emptyLoopState(), ...current.loop };
    const blocks = loop.repairBlocks + 1;
    if (blocks > limits.maxRepairAttempts) {
      current.status = "blocked";
      current.blocker = { reason: `The completion gate could not confirm verification within its time budget ${loop.repairBlocks} times (${why}).`, at: new Date().toISOString() };
      return { exhausted: true, blocks: loop.repairBlocks };
    }
    current.loop = { ...loop, repairBlocks: blocks };
    return { exhausted: false, blocks };
  }, (current, result) => ({ type: result.exhausted ? "gate.exhausted" : "gate.timeout", why, blocks: result.blocks })).result;
  if (outcome.exhausted) {
    return { systemMessage: `DeliveryIQ: completion is NOT verified: the gate could not finish within its time budget (${why}) on ${outcome.blocks} attempts. The task is marked blocked; check \`${script("verification-registry.mjs")} gate\` and recover with \`${script("task-contract.mjs")} unblock\`.` };
  }
  return {
    decision: "block",
    reason: `DeliveryIQ completion gate (${outcome.blocks}/${limits.maxRepairAttempts}): verification could not be confirmed within the hook's time budget (${why}), so the task is not shown to be done. Run \`${script("verification-registry.mjs")} gate\` to see the verdict, and run what it reports as missing or stale.`,
    systemMessage: `DeliveryIQ: completion claim blocked: verification not confirmed in time (${outcome.blocks}/${limits.maxRepairAttempts}).`,
  };
}

export function budgetSeconds(root) {
  const value = loadConfig(root).verification?.stopGateBudgetSeconds;
  return Number.isInteger(value) && value >= 5 && value <= 25 ? value : DEFAULT_BUDGET_SECONDS;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const input = await readStdin();
  let payload = {};
  try {
    payload = JSON.parse(input || "{}");
  } catch {
    payload = {};
  }
  try {
    if (process.argv.includes("--evaluate")) {
      const output = evaluateVerifyStop(payload);
      if (output) process.stdout.write(`${JSON.stringify(output)}\n`);
    } else {
      const judged = needsJudging(payload);
      if (judged) {
        let budget = DEFAULT_BUDGET_SECONDS;
        try {
          budget = budgetSeconds(judged.root);
        } catch {
          budget = DEFAULT_BUDGET_SECONDS;
        }
        const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--evaluate"], { input, encoding: "utf8", timeout: budget * 1000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
        if (child.error || child.status !== 0) {
          const why = child.error?.code === "ETIMEDOUT" ? `over ${budget}s` : `the evaluation ended with ${child.error?.code ?? `exit ${child.status}`}`;
          process.stdout.write(`${JSON.stringify(failClosed(judged.root, judged.limits, why))}\n`);
        } else if (child.stdout.trim()) {
          process.stdout.write(child.stdout.trim().split(/\r?\n/).at(-1) + "\n");
        }
      }
    }
  } catch (error) {
    // Visible, not silent: a broken gate must never read as a passing one. It does not trap the session.
    process.stdout.write(`${JSON.stringify({ systemMessage: `DeliveryIQ: the verification gate crashed (${error.message}). Completion is NOT verified.` })}\n`);
  }
}
