// Token usage of the Claude Code sessions that worked on a delivery, read from their local transcripts.
// Only the usage counters, the model id and timestamps are used; message content is never returned or stored.
// Everything here is measured. When a transcript is missing the answer is "not measured", never zero.

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";

const SESSION_ID = /^[0-9a-f-]{8,64}$/i;
const MAX_BYTES = 300 * 1024 * 1024;
const blank = () => ({ requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
const count = (value) => (Number.isFinite(value) && value > 0 ? value : 0);

/** Sums one transcript. A streamed reply is logged once per content block with the same id: count it once. */
export function transcriptUsage(text, { since = null } = {}) {
  const requests = new Map();
  let compactions = 0;
  for (const line of text.split("\n")) {
    if (!line.includes('"usage"') && !line.includes('"compact_boundary"')) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (since && entry.timestamp && entry.timestamp < since) continue;
    if (entry.subtype === "compact_boundary") compactions += 1;
    const usage = entry.message?.usage;
    if (entry.type === "assistant" && usage) requests.set(entry.message.id ?? entry.requestId ?? requests.size, usage);
  }
  const total = blank();
  let peakContext = 0;
  for (const usage of requests.values()) {
    total.requests += 1;
    total.input += count(usage.input_tokens);
    total.output += count(usage.output_tokens);
    total.cacheRead += count(usage.cache_read_input_tokens);
    total.cacheWrite += count(usage.cache_creation_input_tokens);
    peakContext = Math.max(peakContext, count(usage.input_tokens) + count(usage.cache_read_input_tokens) + count(usage.cache_creation_input_tokens) + count(usage.output_tokens));
  }
  return { ...total, peakContext, compactions };
}

function read(file) {
  return statSync(file).size > MAX_BYTES ? null : readFileSync(file, "utf8");
}

export function sessionUsage({ root, sessions, since = null, hardLimit = Infinity, home }) {
  const ids = (sessions ?? []).filter((id) => SESSION_ID.test(id));
  if (!ids.length) return { measured: false, reason: "no session id was recorded with the plan" };
  const directory = join(home, ".claude", "projects", root.replace(/[^A-Za-z0-9]/g, "-"));
  const main = blank();
  const agents = [];
  let mainPeak = 0;
  let compactions = 0;
  let found = 0;
  for (const id of ids) {
    const file = join(directory, `${id}.jsonl`);
    const text = existsSync(file) ? read(file) : null;
    if (text === null) continue;
    found += 1;
    const usage = transcriptUsage(text, { since });
    for (const key of Object.keys(main)) main[key] += usage[key];
    mainPeak = Math.max(mainPeak, usage.peakContext);
    compactions += usage.compactions;
    const children = join(directory, id, "subagents");
    if (!existsSync(children)) continue;
    for (const name of readdirSync(children).filter((entry) => entry.endsWith(".jsonl"))) {
      const child = read(join(children, name));
      const result = child === null ? null : transcriptUsage(child, { since });
      if (result?.requests) agents.push({ agent: basename(name, ".jsonl"), ...result });
    }
  }
  if (!found) return { measured: false, reason: `no transcript of this delivery's session(s) under ${directory}` };
  const total = blank();
  for (const part of [main, ...agents]) for (const key of Object.keys(total)) total[key] += part[key];
  return {
    measured: true,
    note: "every request of these sessions since the plan was created, including work unrelated to the delivery",
    total,
    orchestrator: { ...main, peakContext: mainPeak, compactions },
    agents: { count: agents.length, largestPeakContext: Math.max(0, ...agents.map((item) => item.peakContext)), aboveHardBudget: agents.filter((item) => item.peakContext > hardLimit).map((item) => item.agent) },
  };
}
