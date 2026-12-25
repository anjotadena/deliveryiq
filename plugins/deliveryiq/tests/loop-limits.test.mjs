import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { LIFETIME_FACTOR, MAX_ATTEMPT_RESETS, NODE_CONTRACTS, NODE_ORDER, REVIEW_ATTEMPTS_BY_PROFILE } from "../scripts/graph-state.mjs";

const references = join(dirname(fileURLToPath(import.meta.url)), "..", "references");
const read = (name) => readFileSync(join(references, name), "utf8");

// The graph contract's node table is the one place node attempt limits are written down; it must match the script.
test("the documented node attempts, review budgets and reset limit match the script", () => {
  const graph = read("graph-contract.md");
  for (const node of NODE_ORDER) {
    const row = graph.split(/\r?\n/).find((line) => line.startsWith(`| \`${node}\` |`) && line.split("|").length > 5);
    assert.ok(row, `graph-contract.md has a row for ${node}`);
    const attempts = row.split("|")[3].trim();
    const expected = node === "review" ? `${REVIEW_ATTEMPTS_BY_PROFILE.standard} (${REVIEW_ATTEMPTS_BY_PROFILE.critical} in Critical)` : String(NODE_CONTRACTS[node].maxAttempts);
    assert.equal(attempts, expected, `${node} attempts`);
  }
  assert.match(graph, new RegExp(`at most ${MAX_ATTEMPT_RESETS} times`));
  assert.match(graph, new RegExp(`${LIFETIME_FACTOR} × the node's attempts`));
  const cycles = read("adaptive-delivery.md").split(/\r?\n/).find((line) => line.startsWith("| Review cycles after the first review"));
  assert.deepEqual(cycles.split("|").slice(2, 5).map((cell) => Number(cell.trim())), ["fast", "standard", "critical"].map((profile) => REVIEW_ATTEMPTS_BY_PROFILE[profile] - 1));
});
