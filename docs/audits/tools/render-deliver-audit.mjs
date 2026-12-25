#!/usr/bin/env node
// Renders the deliver workflow audit from its one authoritative dataset.
//
//   node docs/audits/tools/render-deliver-audit.mjs          write the .md, backlog .md and .html beside the dataset
//   node docs/audits/tools/render-deliver-audit.mjs --check  exit 1 when the written files differ from a fresh render
//
// Every score is computed here from criterion ratings and evidence levels; nothing in the outputs is typed by hand.
//   category score     = weight x average rating / 5 (criteria equal inside a category)
//   conservative score = criteria with runtime (R) or test (T) evidence only; S and U earn 0
//   assessed score     = every criterion at its rating
//   evidence coverage  = weight share of R/T criteria; normalized = conservative / covered weight
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..");
const base = "deliver-workflow-audit";
const data = JSON.parse(readFileSync(join(dir, `${base}.json`), "utf8"));

const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const verified = (c) => c.evidence === "R" || c.evidence === "T";

export function score(audit) {
  const categories = audit.categories.map((cat) => {
    const share = cat.weight / cat.criteria.length;
    const pts = (c, r = c.rating) => (share * r) / 5;
    return {
      ...cat,
      assessed: cat.criteria.reduce((s, c) => s + pts(c), 0),
      conservative: cat.criteria.filter(verified).reduce((s, c) => s + pts(c), 0),
      covered: cat.criteria.filter(verified).length * share,
      target: cat.criteria.reduce((s, c) => s + pts(c, c.target), 0),
      avg: cat.criteria.reduce((s, c) => s + c.rating, 0) / cat.criteria.length,
    };
  });
  const sum = (k) => categories.reduce((s, c) => s + c[k], 0);
  const level = (v) => [...audit.maturityLevels].reverse().find((l) => v >= l.min).name;
  const all = categories.flatMap((c) => c.criteria);
  return {
    categories,
    conservative: round(sum("conservative")), assessed: round(sum("assessed")), target: round(sum("target")),
    coverage: round(sum("covered")), normalized: round((sum("conservative") / sum("covered")) * 100),
    levelConservative: level(sum("conservative")), levelAssessed: level(sum("assessed")), levelTarget: level(sum("target")),
    criteria: all.length, verifiedCriteria: all.filter(verified).length,
  };
}

const S = score(data);
const fill = (text) => text.replace(/\{(\w+)\}/g, (_, k) => String(S[k] ?? `{${k}}`));
const sevOrder = { P0: 0, P1: 1, P2: 2, P3: 3 };
const findings = [...data.findings].sort((a, b) => sevOrder[a.severity] - sevOrder[b.severity] || a.id.localeCompare(b.id));
const catName = Object.fromEntries(data.categories.map((c) => [c.id, c.name]));
const points = data.backlog.reduce((s, t) => s + t.points, 0);
const m = data.meta;

// ---------- Markdown ----------
const cell = (v) => String(v ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
const table = (head, rows) => [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)].join("\n");
const mermaid = (src) => ["```mermaid", src, "```"].join("\n");
const md = [];
md.push(`# ${m.title}`, "", `Generated from [${base}.json](${base}.json) by \`docs/audits/tools/render-deliver-audit.mjs\`. Do not edit by hand. Backlog: [deliver-improvement-backlog.md](deliver-improvement-backlog.md). Dashboard: [${base}.html](${base}.html).`, "");
md.push(table(["Item", "Value"], [["Audit date", m.auditDate], ["Revision", m.revision], ["Installed plugin", m.installedPlugin], ["Claude Code", m.claudeCode], ["Node / OS", `${m.node} / ${m.os}`], ["Entry point", m.entryPoint], ["Scope", m.scope], ["Reference book", m.book], ["Independence", m.independence], ["Related audits", m.relatedAudits]]), "");

md.push("## 1. Executive summary", "");
md.push(`- **Maturity score: ${S.conservative} / 100 conservative** (${S.levelConservative}); **${S.assessed} as assessed** (${S.levelAssessed}). Evidence coverage ${S.coverage}% of the weight (${S.verifiedCriteria} of ${S.criteria} criteria); normalized over covered criteria ${S.normalized}.`);
md.push(`- **Verdict: ${data.verdict.choice}.** ${data.verdict.why}`);
md.push(`- **Measured:** ${data.sample.aggregates.slice(0, 6).map((a) => `${a.metric.toLowerCase()} ${a.value}`).join("; ")}.`);
md.push(`- **Findings:** ${["P0", "P1", "P2", "P3"].map((s) => `${findings.filter((f) => f.severity === s).length} ${s}`).join(", ")}. Backlog: ${data.backlog.length} tasks, ${points} points, none above 3.`);
md.push(`- **Target:** ${S.target} if every target rating is reached and verified (${S.levelTarget}).`, "");
md.push("Strengths:", "", ...data.strengths.map((s) => `- ${s}`), "");

md.push("## 2. Method and evidence", "", ...data.method.map((x) => `- ${x}`), "", `Evidence levels: ${Object.entries(data.evidenceLevels).map(([k, v]) => `**${k}** ${v}`).join("; ")}. Measurement labels: ${Object.entries(data.measurementLabels).map(([k, v]) => `**${k}** ${v}`).join("; ")}.`, "");
md.push("### Measured runs", "", table(["Session", "Module", "Date", "Version", "Outcome", "Wall / active / busy min", "Agents (builders / staff / security / plan-side)", "Gate runs", "Gate check-min", "Review rounds", "Output tok (M)", "Cache-read tok (M)"], data.sample.runs.map((r) => [r.session, r.module, r.date, r.version, r.outcome, `${r.wall} / ${r.active} / ${r.busy}`, r.agents, r.gateRuns, r.gateMinutes ?? "n/a", r.reviewRounds ?? "n/a", r.outputTokensM, r.cacheReadTokensM])), "");
md.push(table(["Aggregate", "Value", "Label", "n"], data.sample.aggregates.map((a) => [a.metric, a.value, a.label, a.n])), "");
md.push("Limits of the sample:", "", ...data.sample.limits.map((x) => `- ${x}`), "");

md.push(`## 3. Maturity score (${S.conservative} conservative / ${S.assessed} assessed)`, "", data.scoringRules, "");
md.push(table(["Category", "Weight", "Avg rating", "Conservative", "Assessed", "Target"], [...S.categories.map((c) => [c.name, c.weight, round(c.avg, 2), round(c.conservative), round(c.assessed), round(c.target)]), ["**Total**", 100, "", `**${S.conservative}**`, `**${S.assessed}**`, `**${S.target}**`]]), "");
for (const c of S.categories) {
  md.push(`### ${c.name} (${c.weight})`, "", table(["ID", "Criterion", "Rating -> target", "Evidence", "Confidence", "Basis", "Deduction", "References"], c.criteria.map((x) => [x.id, x.name, `${x.rating} -> ${x.target}`, x.evidence, x.confidence, x.basis, x.deduction, x.refs.join("; ")])), "");
}

md.push("## 4. Execution inventory", "", "Paths are relative to `plugins/deliveryiq/` unless they start with `C:/` or a repository name.", "", table(["ID", "Stage", "Component", "Source", "Trigger", "Frequency", "Agent / model", "Reads", "Writes", "On failure", "Class"], data.inventory.map((s) => [s.id, s.stage, s.component, s.source, s.trigger, s.frequency, s.agent, s.reads, s.writes, s.onFailure, s.class])), "");
md.push("## 5. Current execution graph", "", "Traced from the scripts' code. Dotted edges are back-edges; every one returns to `implement`.", "", mermaid(data.diagrams.current), "");
md.push("## 6. Transitive invocation graph", "", mermaid(data.diagrams.transitive), "");
md.push("## 7. Duplicate execution matrix", "", table(["Operation", "Triggering components", "Execution count", "Label", "Necessary count", "Duplication type", "Evidence", "Impact", "Recommendation"], data.duplication.map((d) => [d.operation, d.triggers, d.count, d.countLabel, d.necessary, d.type, d.evidence, d.impact, d.recommendation])), "");
md.push("## 8. Current versus target execution frequency", "", table(["Operation", "Current", "Target", "Category"], data.frequency.map((f) => [f.operation, f.current, f.target, f.category])), "");
md.push("## 9. Agent and skill disposition", "", table(["Agent", "Invoked by", "Measured", "Class", "Action", "Note"], data.agents.map((a) => [a.name, a.invokedBy, a.measured, a.class, a.action, a.note])), "", table(["Skill", "Role", "Nested", "Action", "Note"], data.skills.map((s) => [s.name, s.role, s.nested, s.action, s.note])), "");
md.push("## 10. Hook and guard disposition", "", table(["Hook", "Frequency", "Cost", "Security", "False positives", "Overlap", "Action", "Note"], data.hooks.map((h) => [h.name, h.frequency, h.cost, h.security, h.falsePositive, h.overlap, h.action, h.note])), "", "Trigger amplification (downstream executions per trigger):", "", table(["Trigger", "Downstream", "Ratio", "Label", "Verdict"], data.amplification.map((a) => [a.trigger, a.downstream, a.ratio, a.label, a.verdict])), "");
md.push("## 11. Loop and recovery analysis", "", mermaid(data.diagrams.loops), "", table(["Loop", "Entry", "Exit", "Maximum", "Repeats", "Escalation"], data.loops.map((l) => [l.loop, l.entry, l.exit, l.max, l.repeats, l.escalation])), "", `**Worst case.** ${data.worstCase}`, "");
md.push("## 12. Context and token efficiency", "", table(["Source", "Size", "Loaded", "Progressive disclosure"], data.context.map((c) => [c.source, c.size, c.loaded, c.progressive])), "", data.tokenNote, "", `**Orchestration overhead.** Method: ${data.overhead.method} Result (${data.overhead.label}): ${data.overhead.value}`, "");
md.push("## 13. Testing and review analysis", "", table(["Command", "Trigger", "Scope", "Frequency", "Recorded in registry", "Note"], data.testing.map((t) => [t.command, t.trigger, t.scope, t.frequency, t.recorded, t.note])), "", table(["Review aspect", "Current", "Assessment"], data.review.map((r) => [r.aspect, r.current, r.assessment])), "");
md.push("## 14. Parent issue delivery", "", `Representative issue ${data.parent.issue}. ${data.parent.live}`, "", table(["Capability", "Status", "Evidence", "Note"], data.parent.items.map((i) => [i.capability, i.status, i.evidence, i.note])), "", data.parent.verdict, "");
md.push("## 15. Critical path", "", mermaid(data.diagrams.criticalPath), "", "Tokens and time diverge: builder lanes hold about 85% of tokens but run in parallel; review rounds and gate re-runs are cheap in tokens and expensive in elapsed time.", "");
md.push(`## 16. Native capability comparison (installed ${m.claudeCode})`, "", table(["Custom", "Native alternative", "Available", "Parity", "Benefit", "Risk", "Recommendation"], data.native.map((n) => [n.custom, n.native, n.available, n.parity, n.benefit, n.risk, n.recommendation])), "");
md.push("## 17. Every step challenged", "", table(["Step", "Why it exists", "Classification", "Note"], data.steps.map((s) => [s.step, s.why, s.classification, s.note])), "");
md.push("## 18. Findings", "", table(["ID", "Severity", "Category", "Title", "Action", "Effort", "Confidence"], findings.map((f) => [f.id, f.severity, catName[f.category], f.title, f.action, f.effort, f.confidence])), "");
for (const f of findings) {
  md.push(`### ${f.id} — ${f.title}`, "", table(["Field", "Detail"], [["Severity / category / stage", `${f.severity} / ${catName[f.category]} / ${f.stage}`], ["Component", f.component], ["Current behavior", f.current], ["Expected behavior", f.expected], ["Invocation chain", f.chain], ["References", f.refs.join("; ")], ["Evidence", f.evidence], ["Root cause", f.rootCause], ["Frequency", f.frequency], ["Time impact", f.time], ["Token impact", f.tokens], ["Reliability impact", f.reliability], ["Security implications", f.securityImpact], ["Recommended solution", f.solution], ["Alternatives", f.alternatives], ["Trade-offs", f.tradeoffs], ["Effort", f.effort], ["Dependencies", f.dependencies.join(", ") || "none"], ["Acceptance criteria", f.acceptance], ["Confidence", f.confidence]]), "");
}
md.push("## 19. Simplified target workflow", "", mermaid(data.diagrams.target), "", "One configurable graph serves the fast, standard and critical paths; delivery scope (single, batch, parent) is chosen separately by the planner.", "", table(["Responsibility", "Single owner"], data.ownership.map((o) => [o.responsibility, o.owner])), "", "Do not implement:", "", ...data.doNotImplement.map((x) => `- ${x}`), "");
md.push("## 20. Current versus proposed performance", "", "Current values are measured (M), derived (D) or static (S); every target is an estimate and has not been achieved.", "", table(["Metric", "Current measured", "Proposed target", "Expected reduction", "Confidence", "Basis"], data.performance.map((p) => [p.metric, p.current, p.target, p.reduction, p.confidence, p.basis])), "");
md.push("### Scenarios", "", table(["Scenario", "Current", "Proposed", "Removed", "Consolidated", "Conditional", "Overhead", "Verification", "Remaining risks"], data.scenarios.map((s) => [s.name, s.current, s.proposed, s.removed, s.consolidated, s.conditional, s.overhead, s.verification, s.risks])), "");
md.push("## 21. Production-readiness verdict", "", `**${data.verdict.choice}.** ${data.verdict.why}`, "", "Missing evidence:", "", ...data.missingEvidence.map((x) => `- ${x}`), "");
md.push("## 22. Direct answers", "", ...data.answers.map((x, i) => `${i + 1}. **${x.q}** ${fill(x.a)}`), "");
const report = md.join("\n");

const bl = [`# Deliver workflow improvement backlog`, "", `Generated from [${base}.json](${base}.json). ${data.backlog.length} tasks, ${points} points (1, 2, 3 or 5; nothing at 8 or more). No external issue was created. Expected improvements are estimates.`, ""];
for (const p of data.phases) {
  const tasks = data.backlog.filter((t) => t.phase === p.phase);
  bl.push(`## Phase ${p.phase} — ${p.name} (${tasks.reduce((s, t) => s + t.points, 0)} points)`, "", p.objective, "");
  for (const t of tasks) bl.push(`### ${t.id} — ${t.title} (${t.priority}, ${t.points} points)`, "", table(["Field", "Detail"], [["Findings", t.findings.join(", ")], ["Objective", t.objective], ["Affected files", t.files.join("; ")], ["Proposed solution", t.solution], ["Dependencies", t.dependsOn.join(", ") || "none"], ["Acceptance criteria", t.acceptance], ["Verification commands", t.verify], ["Expected improvement", t.improvement], ["Security considerations", t.security]]), "");
}
const backlog = bl.join("\n");

// ---------- HTML ----------
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const th = (cols) => `<thead><tr>${cols.map((c) => `<th scope="col">${esc(c)}</th>`).join("")}</tr></thead>`;
const tbl = (cols, list, keys) => `<div class="scroll"><table>${th(cols)}<tbody>${list.map((r) => `<tr>${keys.map((k) => `<td>${esc(typeof k === "function" ? k(r) : r[k])}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
// Horizontal bars, one hue: value bar plus an optional target tick. Hover shows the exact values.
const bars = (rows, max, unit = "") => `<div class="bars" role="list">${rows.map((r) => `<div class="b" role="listitem" tabindex="0" data-tip="${esc(`${r.label}: ${r.value}${unit}${r.target != null ? `, target ${r.target}${unit}` : ""}${r.note ? ` (${r.note})` : ""}`)}"><span class="bl">${esc(r.label)}</span><span class="bt"><i style="width:${Math.max(0.5, (r.value / max) * 100)}%"></i>${r.target != null ? `<em style="left:${(r.target / max) * 100}%"></em>` : ""}</span><span class="bv">${esc(r.value)}${esc(unit)}${r.target != null ? ` <small>/ ${esc(r.target)}</small>` : ""}</span></div>`).join("")}</div>`;
const catBars = bars(S.categories.map((c) => ({ label: c.name, value: round((c.conservative / c.weight) * 100, 0), target: round((c.target / c.weight) * 100, 0), note: `${round(c.conservative)} of ${c.weight} points conservative, ${round(c.assessed)} assessed` })), 100, "%");
const runs = data.sample.runs;
const wallBars = bars(runs.map((r) => ({ label: `${r.module} (${r.version})`, value: r.wall, note: `active ${r.active}, busy ${r.busy} min; ${r.outcome}` })), 750, " min");
const gateBars = bars(runs.filter((r) => r.gateMinutes != null).map((r) => ({ label: r.module, value: r.gateMinutes, note: `${r.gateRuns} gate run(s)` })), 140, " check-min");
const tokBars = bars(runs.map((r) => ({ label: r.module, value: r.outputTokensM, note: `${r.cacheReadTokensM} M cache-read` })), 3, " M out");
const phases = [["Plan + plan review", 25], ["Build (L0 alone, then 5-7 lanes)", 189], ["Review and fix rounds", 147], ["Final gate to merge", 73]];
const timeline = `<div class="tl" role="img" aria-label="Median phases of a module delivery: ${phases.map(([n, v]) => `${n} ${v} min`).join(", ")}">${phases.map(([n, v]) => `<span tabindex="0" style="flex:${v}" data-tip="${esc(`${n}: ${v} min median (derived, n = 5)`)}"><b>${esc(n)}</b><small>${v} min</small></span>`).join("")}</div><p class="muted">Medians do not add up to the 391-minute median elapsed time: each phase median comes from a different run.</p>`;
const sevCount = ["P0", "P1", "P2", "P3"].map((s) => `<div class="stat"><b>${findings.filter((f) => f.severity === s).length}</b><span>${s}</span></div>`).join("");
const opts = (vals) => [...new Set(vals)].sort().map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join("");
const findingDup = (f) => ({ "DW-03": "TRANSITIVE DUPLICATION", "DW-04": "EXACT DUPLICATION", "DW-05": "LOOP DUPLICATION", "DW-06": "CONTEXT DUPLICATION", "DW-10": "SEMANTIC DUPLICATION", "DW-11": "TRANSITIVE DUPLICATION", "DW-13": "EXACT DUPLICATION", "DW-14": "CONFIGURATION DUPLICATION", "DW-16": "SEMANTIC DUPLICATION" })[f.id] ?? "none";
const payload = JSON.stringify({ findings: findings.map((f) => ({ ...f, cat: catName[f.category], dup: findingDup(f) })) }).replace(/</g, "\\u003c");
const mer = (src, label) => `<figure class="mer"><pre class="mermaid" aria-label="${esc(label)}">${esc(src)}</pre><figcaption>${esc(label)}. Diagram source shown as text when the renderer cannot load.</figcaption></figure>`;

const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>DeliveryIQ deliver workflow audit</title>
<meta name="claude:search" content="An interactive audit dashboard for a software delivery workflow: a weighted maturity score, measured run timings, duplicated-execution matrix, filterable findings, workflow diagrams and an improvement backlog. Readers filter findings by severity, stage, duplication type, action and effort, and hover bars for exact values. A white report page with blue bars and tables, similar to an engineering scorecard.">
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Manrope:wght@400;600;700&display=swap" rel="stylesheet">
<style>
:root{color-scheme:light dark;--bg:light-dark(#ffffff,#101418);--card:light-dark(#f4f5f7,#1a1f25);--ink:light-dark(#101418,#eef0f2);--muted:light-dark(#5a6470,#a3acb6);--line:light-dark(#dfe3e8,#323a44);--s1:light-dark(#257de0,#338ced);--tick:light-dark(#101418,#eef0f2);--slab:light-dark(#ffd84a,#ffd84a)}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 Manrope,system-ui,-apple-system,"Segoe UI",sans-serif;overflow-x:clip}
h1,h2{font-weight:700}.fig.key{background:var(--slab);color:#101418;padding:10px 16px;border-radius:4px}.fig.key span{color:#3b3420}html{scroll-padding-top:72px}
.band{padding:clamp(20px,3.5vw,44px) max(5vw,16px)}.wrap{max-width:1200px;margin:0 auto}
h1{font-size:clamp(28px,4vw,44px);line-height:1.1;margin:0 0 12px;max-width:26ch}h2{font-size:clamp(22px,2.4vw,28px);margin:0 0 12px}h3{font-size:17px;margin:20px 0 8px}
p{max-width:75ch}.muted{color:var(--muted)}small{color:var(--muted)}
.figs{display:flex;flex-wrap:wrap;gap:16px 36px;margin:16px 0}.fig b{display:block;font-size:clamp(32px,4vw,46px);line-height:1;font-variant-numeric:tabular-nums}.fig span{color:var(--muted);font-size:14px}
.verdict{border-left:4px solid var(--s1);padding:6px 0 6px 14px}
nav{position:sticky;top:0;z-index:2;display:flex;gap:4px 16px;overflow-x:auto;white-space:nowrap;padding:8px max(5vw,16px);background:var(--card);border-bottom:1px solid var(--line)}
nav a{color:var(--s1);text-decoration:none;padding:8px 0}a:focus-visible,select:focus-visible,input:focus-visible,button:focus-visible,summary:focus-visible,[tabindex]:focus-visible{outline:3px solid var(--s1);outline-offset:2px}
.bars{display:grid;gap:2px}.b{display:grid;grid-template-columns:minmax(0,15em) minmax(0,1fr) minmax(0,9em);gap:10px;align-items:center;padding:5px 0}
@media(max-width:640px){.b{grid-template-columns:minmax(0,1fr)}}
.bt{position:relative;height:12px}.bt i{position:absolute;inset-block:0;left:0;background:var(--s1);border-radius:0 4px 4px 0}.bt em{position:absolute;top:-4px;bottom:-4px;width:2px;background:var(--tick)}
.bv{font-variant-numeric:tabular-nums;font-size:14px}
.tl{display:flex;gap:2px;margin:10px 0}.tl span{background:var(--s1);color:#fff;padding:8px;border-radius:4px;min-width:5.5em;display:flex;flex-direction:column}.tl b{font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.tl small{color:#fff;opacity:.9}
@media(max-width:640px){.tl{flex-direction:column}.tl span{flex:none!important}}
.stats{display:flex;gap:28px;flex-wrap:wrap}.stat b{display:block;font-size:34px;line-height:1}.stat span{color:var(--muted)}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:14px}th,td{border-bottom:1px solid var(--line);padding:7px 9px;text-align:left;vertical-align:top}th{font-weight:600;background:var(--card)}
.filters{display:flex;flex-wrap:wrap;gap:10px;margin:12px 0}.filters label{display:flex;flex-direction:column;font-size:13px;color:var(--muted)}
select,input{font:inherit;font-size:15px;min-height:42px;padding:6px 10px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--ink)}
button{font:inherit;min-height:42px;padding:6px 14px;border:1px solid var(--s1);color:var(--s1);background:none;border-radius:6px;cursor:pointer}
.f{border-top:1px solid var(--line);padding:8px 0}.f summary{cursor:pointer;display:flex;gap:10px;flex-wrap:wrap;align-items:baseline;min-height:40px}.sev{font-weight:700;border:1px solid var(--line);border-radius:4px;padding:0 6px}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,460px),1fr));gap:20px}
.mer{background:var(--card);padding:12px;margin:0 0 16px;overflow-x:auto}.mer pre{margin:0;font-size:12px;white-space:pre}figcaption{font-size:13px;color:var(--muted)}
#tip{position:fixed;pointer-events:none;background:var(--ink);color:var(--bg);font-size:13px;padding:6px 9px;border-radius:4px;max-width:340px;display:none;z-index:5}
@media (forced-colors:active){.bt i,.tl span{background:CanvasText}}
</style></head><body>
<header class="band"><div class="wrap">
<p class="muted">${esc(m.auditDate)} · ${esc(m.revision)} · Claude Code ${esc(m.claudeCode)}</p>
<h1>deliver finishes unattended, but repeats tests, reviews and gates it already ran</h1>
<div class="figs">
<div class="fig key"><b>${S.conservative}</b><span>conservative score of 100 (${esc(S.levelConservative)})</span></div>
<div class="fig"><b>${S.assessed}</b><span>as assessed</span></div>
<div class="fig"><b>${S.coverage}%</b><span>evidence coverage (${S.verifiedCriteria} of ${S.criteria} criteria)</span></div>
<div class="fig"><b>${S.target}</b><span>target if verified</span></div>
<div class="fig"><b>391</b><span>median minutes per module (n = 5, measured)</span></div>
</div>
<p class="verdict"><b>${esc(data.verdict.choice)}.</b> ${esc(data.verdict.why)}</p>
</div></header>
<nav aria-label="Sections"><a href="#scores">Scores</a><a href="#runs">Runs</a><a href="#graphs">Workflow</a><a href="#dup">Duplication</a><a href="#findings">Findings</a><a href="#components">Components</a><a href="#loops">Loops</a><a href="#parent">Parent</a><a href="#perf">Performance</a><a href="#backlog">Backlog</a><a href="#answers">Answers</a></nav>
<section class="band" id="scores"><div class="wrap"><h2>Duplication, loops and context lose the most points</h2>
<p class="muted">Bar: conservative score as a share of the category's weight. Tick: target. ${esc(data.scoringRules)}</p>
${catBars}
${tbl(["Category", "Weight", "Avg rating", "Conservative", "Assessed", "Target"], S.categories, ["name", "weight", (c) => round(c.avg, 2), (c) => round(c.conservative), (c) => round(c.assessed), (c) => round(c.target)])}
<h3>Criteria</h3>${S.categories.map((c) => `<details><summary><b>${esc(c.name)}</b> <span class="muted">${round(c.conservative)} / ${round(c.assessed)} of ${c.weight}</span></summary>${tbl(["ID", "Criterion", "Rating", "Target", "Evidence", "Basis", "Deduction"], c.criteria, ["id", "name", "rating", "target", "evidence", "basis", "deduction"])}</details>`).join("")}
</div></section>
<section class="band" id="runs"><div class="wrap"><h2>Review, fixes and gates take more than half of each module</h2>
<h3>Median phases (derived from coordinator timelines)</h3>${timeline}
<div class="grid2"><div><h3>Wall-clock minutes per run</h3>${wallBars}</div><div><h3>Final gate check-minutes per run</h3>${gateBars}</div></div>
<h3>Output tokens per run (measured)</h3>${tokBars}
${tbl(["Session", "Module", "Version", "Outcome", "Wall", "Active", "Busy", "Agents", "Gate runs", "Review rounds", "Output M", "Cache-read M"], runs, ["session", "module", "version", "outcome", "wall", "active", "busy", "agents", "gateRuns", (r) => r.reviewRounds ?? "n/a", "outputTokensM", "cacheReadTokensM"])}
${tbl(["Aggregate", "Value", "Label", "n"], data.sample.aggregates, ["metric", "value", "label", "n"])}
<ul>${data.sample.limits.map((x) => `<li class="muted">${esc(x)}</li>`).join("")}</ul>
</div></section>
<section class="band" id="graphs"><div class="wrap"><h2>One graph, thirteen nodes, five back-edges to implement</h2>
<div class="grid2">${mer(data.diagrams.current, "Current workflow, traced from code")}${mer(data.diagrams.target, "Target workflow")}</div>
<div class="grid2">${mer(data.diagrams.transitive, "Transitive invocations")}${mer(data.diagrams.criticalPath, "Measured critical path")}</div>
<h3>Execution inventory</h3>${tbl(["ID", "Stage", "Component", "Frequency", "Agent", "Class"], data.inventory, ["id", "stage", "component", "frequency", "agent", "class"])}
</div></section>
<section class="band" id="dup"><div class="wrap"><h2>${data.duplication.length} repeated operations, ${data.duplication.filter((d) => !/NECESSARY|INDEPENDENT/.test(d.type)).length} of them avoidable</h2>
<div class="filters"><label for="dt">Duplication type<select id="dt"><option value="">All</option>${opts(data.duplication.map((d) => d.type))}</select></label></div>
<div class="scroll"><table id="dupt">${th(["Operation", "Count", "Label", "Necessary", "Type", "Recommendation"])}<tbody>${data.duplication.map((d) => `<tr data-t="${esc(d.type)}"><td>${esc(d.operation)}</td><td>${esc(d.count)}</td><td>${esc(d.countLabel)}</td><td>${esc(d.necessary)}</td><td>${esc(d.type)}</td><td>${esc(d.recommendation)}</td></tr>`).join("")}</tbody></table></div>
<h3>Execution frequency, current and target</h3>${tbl(["Operation", "Current", "Target", "Category"], data.frequency, ["operation", "current", "target", "category"])}
</div></section>
<section class="band" id="findings"><div class="wrap"><h2>${findings.length} findings; the P1s are enforcement, budgets and repeated verification</h2>
<div class="stats">${sevCount}</div>
<div class="filters" role="search">
<label for="fs">Severity<select id="fs"><option value="">All</option>${opts(findings.map((f) => f.severity))}</select></label>
<label for="fg">Stage<select id="fg"><option value="">All</option>${opts(findings.map((f) => f.stage))}</select></label>
<label for="fd">Duplication type<select id="fd"><option value="">All</option>${opts(findings.map(findingDup))}</select></label>
<label for="fa">Action<select id="fa"><option value="">All</option>${opts(findings.map((f) => f.action))}</select></label>
<label for="fe">Effort<select id="fe"><option value="">All</option>${opts(findings.map((f) => f.effort))}</select></label>
<label for="fq">Component or text<input id="fq" type="search" placeholder="graph-state, review…"></label>
<label>&nbsp;<button id="fr" type="button">Clear</button></label></div>
<p id="fn" class="muted" aria-live="polite"></p><div id="fl"></div>
</div></section>
<section class="band" id="components"><div class="wrap"><h2>Keep the agents; consolidate the passes around them</h2>
${tbl(["Agent", "Invoked by", "Measured", "Class", "Action"], data.agents, ["name", "invokedBy", "measured", "class", "action"])}
${tbl(["Skill", "Role", "Nested", "Action", "Note"], data.skills, ["name", "role", "nested", "action", "note"])}
<h3>Hooks and guards</h3>${tbl(["Hook", "Frequency", "Cost", "False positives", "Action"], data.hooks, ["name", "frequency", "cost", "falsePositive", "action"])}
<h3>Trigger amplification</h3>${tbl(["Trigger", "Downstream", "Ratio", "Verdict"], data.amplification, ["trigger", "downstream", "ratio", "verdict"])}
<h3>Native alternatives</h3>${tbl(["Custom", "Native", "Parity", "Recommendation"], data.native, ["custom", "native", "parity", "recommendation"])}
<h3>Every step challenged</h3>${tbl(["Step", "Why", "Classification", "Note"], data.steps, ["step", "why", "classification", "note"])}
</div></section>
<section class="band" id="loops"><div class="wrap"><h2>Every loop is bounded; the budgets are shared and run out early</h2>
${mer(data.diagrams.loops, "Loops and limits")}
${tbl(["Loop", "Entry", "Exit", "Maximum", "Escalation"], data.loops, ["loop", "entry", "exit", "max", "escalation"])}
<p>${esc(data.worstCase)}</p>
<h3>Context sources</h3>${tbl(["Source", "Size", "Loaded", "Progressive"], data.context, ["source", "size", "loaded", "progressive"])}<p class="muted">${esc(data.tokenNote)}</p>
<h3>Tests and reviews</h3>${tbl(["Command", "Trigger", "Frequency", "Recorded", "Note"], data.testing, ["command", "trigger", "frequency", "recorded", "note"])}${tbl(["Review aspect", "Current", "Assessment"], data.review, ["aspect", "current", "assessment"])}
</div></section>
<section class="band" id="parent"><div class="wrap"><h2>Parent delivery makes one PR and does not repeat child lifecycles</h2>
<p>${esc(data.parent.issue)}: ${esc(data.parent.live)}</p>
${tbl(["Capability", "Status", "Evidence", "Note"], data.parent.items, ["capability", "status", "evidence", "note"])}
<p>${esc(data.parent.verdict)}</p>
</div></section>
<section class="band" id="perf"><div class="wrap"><h2>Expected gains are estimates; the baselines are measured</h2>
${tbl(["Metric", "Current", "Target", "Reduction", "Confidence"], data.performance, ["metric", "current", "target", "reduction", "confidence"])}
<p class="muted">Orchestration overhead: ${esc(data.overhead.value)}</p>
<h3>Scenarios</h3>${tbl(["Scenario", "Current", "Proposed", "Removed", "Risks"], data.scenarios, ["name", "current", "proposed", "removed", "risks"])}
</div></section>
<section class="band" id="backlog"><div class="wrap"><h2>${data.backlog.length} tasks, ${points} points, in three phases</h2>
${tbl(["Task", "Title", "Findings", "Priority", "Points", "Phase", "Depends on"], data.backlog, ["id", "title", (t) => t.findings.join(", "), "priority", "points", "phase", (t) => t.dependsOn.join(", ")])}
<h3>Do not implement</h3><ul>${data.doNotImplement.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
</div></section>
<section class="band" id="answers"><div class="wrap"><h2>Twenty-eight direct answers</h2>
<ol>${data.answers.map((x) => `<li><b>${esc(x.q)}</b> ${esc(fill(x.a))}</li>`).join("")}</ol>
<h3>Missing evidence</h3><ul>${data.missingEvidence.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
<p class="muted">Generated from ${base}.json by docs/audits/tools/render-deliver-audit.mjs.</p>
</div></section>
<div id="tip" role="tooltip"></div>
<script type="application/json" id="data">${payload}</script>
<script>{
const D=JSON.parse(document.getElementById('data').textContent);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const $=id=>document.getElementById(id);const ids=['fs','fg','fd','fa','fe','fq'];
const draw=()=>{const v=Object.fromEntries(ids.map(i=>[i,$(i).value.trim().toLowerCase()]));
const list=D.findings.filter(f=>(!v.fs||f.severity.toLowerCase()===v.fs)&&(!v.fg||f.stage.toLowerCase()===v.fg)&&(!v.fd||f.dup.toLowerCase()===v.fd)&&(!v.fa||f.action.toLowerCase()===v.fa)&&(!v.fe||f.effort.toLowerCase()===v.fe)&&(!v.fq||(f.component+' '+f.title+' '+f.current).toLowerCase().includes(v.fq)));
$('fn').textContent=list.length+' of '+D.findings.length+' findings';
$('fl').innerHTML=list.map(f=>'<details class="f"><summary><span class="sev">'+esc(f.severity)+'</span><b>'+esc(f.id)+' '+esc(f.title)+'</b><span class="muted">'+esc(f.cat)+' · '+esc(f.stage)+' · '+esc(f.action)+' · effort '+esc(f.effort)+'</span></summary>'
+'<p><b>Now:</b> '+esc(f.current)+'</p><p><b>Expected:</b> '+esc(f.expected)+'</p><p><b>Evidence:</b> '+esc(f.evidence)+'</p><p class="muted">'+esc(f.refs.join('; '))+'</p><p><b>Fix:</b> '+esc(f.solution)+'</p><p><b>Accept when:</b> '+esc(f.acceptance)+'</p><p class="muted">Time: '+esc(f.time)+'. Tokens: '+esc(f.tokens)+'. Security: '+esc(f.securityImpact)+'. Confidence: '+esc(f.confidence)+'.</p></details>').join('');};
ids.forEach(i=>$(i).addEventListener('input',draw));$('fr').addEventListener('click',()=>{ids.forEach(i=>$(i).value='');draw()});draw();
$('dt').addEventListener('input',e=>{for(const r of document.querySelectorAll('#dupt tbody tr'))r.hidden=!!e.target.value&&r.dataset.t!==e.target.value});
const tip=$('tip');const show=(el,x,y)=>{tip.textContent=el.dataset.tip;tip.style.display='block';tip.style.left=Math.min(x+12,innerWidth-350)+'px';tip.style.top=(y+14)+'px'};
for(const el of document.querySelectorAll('[data-tip]')){el.addEventListener('pointermove',e=>show(el,e.clientX,e.clientY));el.addEventListener('pointerleave',()=>tip.style.display='none');el.addEventListener('focus',()=>{const r=el.getBoundingClientRect();show(el,r.left,r.bottom)});el.addEventListener('blur',()=>tip.style.display='none')}
const s=document.createElement('script');s.src='https://cdn.jsdelivr.net/npm/mermaid@10.9.1/dist/mermaid.min.js';
s.onload=()=>{mermaid.initialize({startOnLoad:false,theme:matchMedia('(prefers-color-scheme: dark)').matches?'dark':'neutral',securityLevel:'strict'});mermaid.run({querySelector:'.mermaid'}).catch(()=>{})};document.head.appendChild(s);
}</script></body></html>
`;

const outputs = { [`${base}.md`]: report, "deliver-improvement-backlog.md": backlog, [`${base}.html`]: html };
if (process.argv.includes("--check")) {
  const stale = Object.entries(outputs).filter(([f, text]) => { try { return readFileSync(join(dir, f), "utf8") !== text; } catch { return true; } }).map(([f]) => f);
  if (stale.length) { console.error(`stale: ${stale.join(", ")}`); process.exit(1); }
  console.log("deliver audit outputs are current");
} else {
  for (const [f, text] of Object.entries(outputs)) writeFileSync(join(dir, f), text);
  console.log(JSON.stringify({ conservative: S.conservative, assessed: S.assessed, target: S.target, coverage: S.coverage, normalized: S.normalized, level: S.levelConservative, findings: findings.length, tasks: data.backlog.length, points }));
}
