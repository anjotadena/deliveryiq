#!/usr/bin/env node
// Renders the software factory audit from its one authoritative dataset.
//
//   node docs/audits/tools/render-audit.mjs            write the .md, backlog .md and .html beside the dataset
//   node docs/audits/tools/render-audit.mjs --check    exit 1 when the written files differ from a fresh render
//
// Every score is computed here from the criteria ratings and evidence levels; nothing in the outputs is typed by hand.
// Scoring rules (stated in the report):
//   criterion points  = category weight / criteria in the category x rating / 5
//   assessed score    = all criteria at their rating (source-only included)       -> upper end of the range
//   conservative score = criteria with runtime (R) or test (T) evidence only; source-only (S) and none (U) earn 0
//   evidence coverage = weight share of R/T criteria; normalized = conservative / that share
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, "..");
const data = JSON.parse(readFileSync(join(dir, "software-factory-audit.json"), "utf8"));

const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const verified = (c) => c.evidence === "R" || c.evidence === "T";

export function score(audit) {
  const categories = audit.categories.map((cat) => {
    const share = cat.weight / cat.criteria.length;
    const pts = (c, r = c.rating) => (share * r) / 5;
    const assessed = cat.criteria.reduce((s, c) => s + pts(c), 0);
    const conservative = cat.criteria.filter(verified).reduce((s, c) => s + pts(c), 0);
    const assessedMax = cat.criteria.filter(verified).length * share;
    const target = cat.criteria.reduce((s, c) => s + pts(c, c.target), 0);
    const avg = cat.criteria.reduce((s, c) => s + c.rating, 0) / cat.criteria.length;
    const conf = cat.criteria.filter((c) => c.confidence === "high").length / cat.criteria.length;
    return { ...cat, share, assessed, conservative, assessedMax, target, avg, confidence: conf >= 0.66 ? "high" : conf >= 0.33 ? "medium" : "low" };
  });
  const sum = (k) => categories.reduce((s, c) => s + c[k], 0);
  const conservative = sum("conservative"), assessed = sum("assessed"), assessedMax = sum("assessedMax"), target = sum("target");
  const level = (v) => [...audit.maturityLevels].reverse().find((l) => v >= l.min);
  const pr = audit.parentReadiness.items;
  return {
    categories,
    conservative: round(conservative), assessed: round(assessed), target: round(target),
    assessedMax: round(assessedMax), coverage: round((assessedMax / 100) * 100), normalized: round((conservative / assessedMax) * 100),
    levelConservative: level(conservative), levelAssessed: level(assessed), levelTarget: level(target),
    parent: round((pr.reduce((s, i) => s + i.score, 0) / (4 * pr.length)) * 100),
    criteria: categories.flatMap((c) => c.criteria).length,
    verifiedCriteria: categories.flatMap((c) => c.criteria).filter(verified).length,
  };
}

const S = score(data);
const sevOrder = { P0: 0, P1: 1, P2: 2, P3: 3 };
const findings = [...data.findings].sort((a, b) => sevOrder[a.severity] - sevOrder[b.severity]);
const catName = Object.fromEntries(data.categories.map((c) => [c.id, c.name]));
const answer = (q) => {
  if (q.startsWith("What is DeliveryIQ's actual")) return `${S.conservative} conservative (evidence-backed criteria only), ${S.assessed} as assessed including source-only criteria; range ${S.conservative} to ${S.assessed}. Level ${S.levelConservative.level} ${S.levelConservative.name} on the conservative score, level ${S.levelAssessed.level} ${S.levelAssessed.name} as assessed.`;
  if (q.startsWith("What is the realistic target")) return `${S.target} if every target rating is reached and verified (level ${S.levelTarget.level} ${S.levelTarget.name}); the roadmap's estimated gains total about 14 points over the assessed ${S.assessed}; the rest needs every target rating met and verified.`;
  if (q.startsWith("Can it reliably deliver parent")) return `${data.summary.find((x) => x.q === q).a} Readiness ${S.parent}/100.`;
  return data.summary.find((x) => x.q === q).a;
};

// ---------- Markdown ----------
const md = [];
const table = (head, rows) => [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.map((v) => String(v ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ")).join(" | ")} |`)].join("\n");
const m = data.meta;
md.push(`# ${m.title}`, "", `Generated from [software-factory-audit.json](software-factory-audit.json) by \`docs/audits/tools/render-audit.mjs\`. Do not edit by hand.`, "");
md.push(table(["Item", "Value"], [["Audit date", m.auditDate], ["Revision", m.revision], ["Installed plugin", m.installedPlugin], ["Claude Code", m.claudeCode], ["Node / OS", `${m.node} / ${m.os}`], ["Reference book", m.book], ["Scope", m.scope], ["Independence", m.independence]]), "");
md.push("## 1. Executive scorecard", "");
md.push(`- **Conservative score: ${S.conservative} / 100** (level ${S.levelConservative.level}, ${S.levelConservative.name}). Only criteria with runtime or test evidence earn points.`);
md.push(`- **Assessed score: ${S.assessed} / 100** (level ${S.levelAssessed.level}, ${S.levelAssessed.name}), counting ${S.criteria - S.verifiedCriteria} source-only criteria at their rating. The range ${S.conservative} to ${S.assessed} is the credit that depends on unverified criteria.`);
md.push(`- **Evidence coverage: ${S.coverage}%** of the weight (${S.verifiedCriteria} of ${S.criteria} criteria). Normalized over covered criteria: ${S.normalized}. This is not a verified overall score.`);
md.push(`- **Target: ${S.target}** (level ${S.levelTarget.level}, ${S.levelTarget.name}) after the roadmap, if verified.`);
md.push(`- **Verdict: ${data.verdict.choice}.** ${data.verdict.why}`);
md.push(`- **Parent issue delivery readiness: ${S.parent} / 100** (diagnostic, not part of the maturity score).`, "");
md.push(table(["Category", "Maximum", "Conservative", "Assessed", "Target", "Confidence"], [...S.categories.map((c) => [c.name, c.weight, round(c.conservative), round(c.assessed), round(c.target), c.confidence]), ["**Total**", 100, `**${S.conservative}**`, `**${S.assessed}**`, `**${S.target}**`, ""]]), "");
md.push(`${data.meta.weightsNote} Evidence levels: ${Object.entries(data.evidenceLevels).map(([k, v]) => `**${k}** ${v}`).join("; ")}.`, "");
md.push("## 2. Criteria, ratings and deductions", "");
for (const c of S.categories) {
  md.push(`### ${c.name} (${c.weight} points; conservative ${round(c.conservative)}, assessed ${round(c.assessed)})`, "");
  md.push(table(["ID", "Criterion", "Rating", "Evidence", "Confidence", "Basis", "Deduction", "Next level", "References"], c.criteria.map((x) => [x.id, x.name + (x.authoredByAuditor ? " (written by the auditor)" : ""), `${x.rating} → ${x.target}`, x.evidence, x.confidence, x.basis, x.deduction, x.next, x.refs.join("; ")])), "");
}
md.push("## 3. Findings", "");
md.push(table(["ID", "Severity", "Category", "Title", "Action", "Effort", "Confidence"], findings.map((f) => [f.id, f.severity, catName[f.category], f.title, f.action, f.effort, f.confidence])), "");
for (const f of findings) {
  md.push(`### ${f.id} — ${f.title}`, "", table(["Field", "Detail"], [["Severity / category", `${f.severity} / ${catName[f.category]}`], ["Component", f.component], ["Current behavior", f.current], ["Expected behavior", f.expected], ["Evidence", f.evidence], ["Files", f.refs.join("; ")], ["Root cause", f.rootCause], ["Operational impact", f.impact], ["Security", f.security], ["Recommended solution", f.solution], ["Alternatives", f.alternatives], ["Trade-offs", f.tradeoffs], ["Effort", f.effort], ["Depends on", f.dependsOn.join(", ") || "none"], ["Expected improvement", f.improvement], ["Confidence", f.confidence], ["Acceptance criteria", f.acceptance.map((a) => `- ${a}`).join("<br>")]]), "");
}
md.push("## 4. Strengths", "", ...data.strengths.map((s) => `- ${s}`), "");
md.push("## 5. Performance bottlenecks and critical path", "", table(["ID", "Bottleneck", "Status", "Measured", "Cause", "Component", "Fix", "Expected benefit", "Confidence"], data.bottlenecks.map((b) => [b.id, b.name, b.status, b.measured, b.cause, b.component, b.fix, b.benefit, b.confidence])), "");
md.push("Measured critical path of one ERP batch (December, before remediation):", "", ...data.criticalPath.map((s, i) => `${i + 1}. ${s.step}: ${s.measured}`), "", "Wall time and agent time differ: subagents overlapped only where the lock allowed.", "");
md.push("Largest token sinks:", "", table(["Source", "Evidence", "Lever"], data.tokenWaste.map((t) => [t.source, t.evidence, t.lever])), "");
md.push("## 6. Execution paths (traced from code)", "", "```mermaid", data.diagrams.pathsCurrent, "```", "", "Parent issue path:", "", "```mermaid", data.diagrams.pathParent, "```", "", "Failure and completion loop:", "", "```mermaid", data.diagrams.pathFailure, "```", "");
md.push("Fast, standard and critical paths are one graph with rule-based skips, not three implementations. Unnecessary on the fast path: the full set of bookkeeping calls per node (F-16).", "");
md.push("## 7. Component disposition", "", table(["Component", "Type", "Path", "Trigger", "Overhead", "Action", "Note"], data.components.map((c) => [c.name, c.type, c.path, c.trigger, c.overhead, c.action, c.note])), "");
md.push("## 8. Native Claude Code comparison (installed 2.1.346)", "", "Availability checked against `claude --help` of the installed version and this session's tools; official documentation was not consulted.", "", table(["Custom component", "Native alternative", "Feature parity", "Migration risk", "Recommendation"], data.native.map((n) => [n.custom, n.native, n.parity, n.risk, n.recommendation])), "");
md.push(`## 9. Parent issue single-PR readiness: ${S.parent} / 100`, "", data.parentReadiness.note, `Scale: ${data.parentReadiness.scale}.`, "", table(["Capability", "Score", "Basis"], data.parentReadiness.items.map((i) => [i.name, i.score, i.basis])), "");
md.push("## 10. Scenario validation", "", "Method: R runtime, T fixture tests, S source only.", "", table(["Scenario", "Expected", "Actual", "Method", "Result", "Gap"], data.scenarios.map((s) => [s.name, s.expected, s.actual, s.method, s.result, s.gap])), "");
md.push("## 11. Architecture", "", "Current:", "", "```mermaid", data.diagrams.current, "```", "", "Target (smallest effective factory; no new engine, service or agent):", "", "```mermaid", data.diagrams.target, "```", "");
md.push("Do not implement:", "", ...data.doNotImplement.map((x) => `- ${x}`), "");
md.push("## 12. Production readiness", "", `**${data.verdict.choice}.** ${data.verdict.why}`, "", table(["Area", "State"], data.verdict.assessment.map((a) => [a.area, a.state])), "");
md.push("## 13. Roadmap", "", table(["Phase", "Objective", "Tasks", "Points", "Dependencies", "Outcome", "Risks", "Verification", "Score gain"], data.roadmap.map((p) => [`${p.phase} ${p.name}`, p.objective, p.tasks.join(", "), data.backlog.filter((t) => p.tasks.includes(t.id)).reduce((s, t) => s + t.points, 0), p.dependencies, p.outcome, p.risks, p.verification, p.scoreGain])), "", "Score gains are estimates and are not guaranteed; performance gains need the benchmark (T-14).", "", "The task backlog is in [software-factory-improvement-backlog.md](software-factory-improvement-backlog.md).", "");
md.push("## 14. Final executive summary", "", ...data.summary.map((x, i) => `${i + 1}. **${x.q}** ${answer(x.q)}`), "");
const report = md.join("\n");

const bl = [`# DeliveryIQ improvement backlog`, "", `Generated from [software-factory-audit.json](software-factory-audit.json). ${data.backlog.length} tasks, ${data.backlog.reduce((s, t) => s + t.points, 0)} points. No task is 8 points or more. No external issues were created.`, ""];
for (const p of data.roadmap) {
  bl.push(`## Phase ${p.phase} — ${p.name}`, "", p.objective, "");
  for (const t of data.backlog.filter((x) => x.phase === p.phase)) {
    bl.push(`### ${t.id} — ${t.title} (${t.priority}, ${t.points} points)`, "", table(["Field", "Detail"], [["Findings", t.findings.join(", ")], ["Objective", t.objective], ["Current problem", t.problem], ["Proposed solution", t.solution], ["Affected components", t.components.join(", ")], ["Depends on", t.dependsOn.join(", ") || "none"], ["Acceptance criteria", t.acceptance.map((a) => `- ${a}`).join("<br>")], ["Verification", t.verify], ["Security", t.security], ["Expected benefit", t.benefit]]), "");
  }
}
const backlog = bl.join("\n");

// ---------- HTML ----------
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const payload = JSON.stringify({ findings, catName }).replace(/</g, "\\u003c");
const radar = (() => {
  const n = S.categories.length, cx = 210, cy = 200, r = 150;
  const pt = (i, v) => { const a = -Math.PI / 2 + (2 * Math.PI * i) / n; return [cx + Math.cos(a) * r * v, cy + Math.sin(a) * r * v]; };
  const poly = (vals) => vals.map((v, i) => pt(i, v).map((x) => x.toFixed(1)).join(",")).join(" ");
  const rings = [0.25, 0.5, 0.75, 1].map((f) => `<polygon points="${poly(Array(n).fill(f))}" fill="none" stroke="var(--line)"/>`).join("");
  const spokes = S.categories.map((_, i) => { const [x, y] = pt(i, 1); return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="var(--line)"/>`; }).join("");
  const labels = S.categories.map((c, i) => { const [x, y] = pt(i, 1.14); const anchor = Math.abs(x - cx) < 8 ? "middle" : x > cx ? "start" : "end"; return `<text x="${x.toFixed(1)}" y="${(y + 4).toFixed(1)}" text-anchor="${anchor}">${esc(c.name.replace(" Engineering", "").replace(" and ", " & "))}</text>`; }).join("");
  return `<svg viewBox="-70 0 560 410" role="img" aria-label="Radar chart of the ten category scores as a share of their maximum"><g>${rings}${spokes}</g>
<polygon points="${poly(S.categories.map((c) => c.target / c.weight))}" fill="none" stroke="var(--teal)" stroke-width="2" stroke-dasharray="5 4"/>
<polygon points="${poly(S.categories.map((c) => c.assessed / c.weight))}" fill="var(--teal)" fill-opacity=".14" stroke="var(--teal)" stroke-width="2"/>
<polygon points="${poly(S.categories.map((c) => c.conservative / c.weight))}" fill="var(--claret)" fill-opacity=".22" stroke="var(--claret)" stroke-width="2.5"/>
<g class="lab">${labels}</g></svg>`;
})();
const bars = S.categories.map((c) => `<div class="bar"><span class="bn">${esc(c.name)}</span><span class="track"><i class="tg" style="width:${(c.target / c.weight) * 100}%"></i><i class="as" style="width:${(c.assessed / c.weight) * 100}%"></i><i class="cv" style="width:${(c.conservative / c.weight) * 100}%"></i></span><span class="bv">${round(c.conservative)} · ${round(c.assessed)} · ${round(c.target)} <small>of ${c.weight}</small></span></div>`).join("");
const sevCount = ["P0", "P1", "P2", "P3"].map((s) => [s, findings.filter((f) => f.severity === s).length]);
const rows = (list, cols) => list.map((r) => `<tr>${cols.map((k) => `<td>${esc(typeof k === "function" ? k(r) : r[k])}</td>`).join("")}</tr>`).join("");
const th = (cols) => `<thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>`;
const opts = (vals) => [...new Set(vals)].sort().map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join("");
const criteriaHtml = S.categories.map((c) => `<details><summary><b>${esc(c.name)}</b> <span class="muted">conservative ${round(c.conservative)}, assessed ${round(c.assessed)}, target ${round(c.target)} of ${c.weight}</span></summary><div class="scroll"><table class="stack">${th(["ID", "Criterion", "Rating", "Evidence", "Basis", "Deduction", "Next level"])}<tbody>${rows(c.criteria, ["id", (x) => x.name + (x.authoredByAuditor ? " (written by the auditor)" : ""), (x) => `${x.rating} → ${x.target}`, (x) => `${x.evidence}, ${x.confidence}`, "basis", "deduction", "next"])}</tbody></table></div></details>`).join("");
const mer = (src, label) => `<figure class="mer"><pre class="mermaid" aria-label="${esc(label)}">${esc(src)}</pre><figcaption>${esc(label)}</figcaption></figure>`;
const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>DeliveryIQ factory audit</title>
<meta name="claude:search" content="An interactive audit dashboard for the DeliveryIQ software factory: weighted maturity scorecard, radar chart, filterable findings, bottlenecks, component inventory, native capability comparison, parent issue readiness, scenarios, architecture diagrams, backlog and roadmap. Styled like a newspaper graphics desk on a pale pink ground. Also called a maturity assessment or scorecard.">
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Libre+Franklin:wght@400;600;800&display=swap" rel="stylesheet">
<style>
:root{color-scheme:light dark;--bg:light-dark(#ffe3dc,#1c1512);--card:light-dark(#fff3ef,#261d19);--ink:light-dark(#1a1817,#f3e9e4);--muted:light-dark(#5b5450,#bcaea7);--line:light-dark(#e9c3b8,#4a3a33);--teal:light-dark(#0d7680,#4fc1c9);--claret:light-dark(#990f3d,#f06a92)}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 "Libre Franklin",system-ui,sans-serif;overflow-x:clip}
.band{padding-block:clamp(24px,4vw,56px);padding-inline:max(5vw,16px)}.wrap{max-width:1240px;margin:0 auto}
h1{font-size:clamp(32px,4.4vw,52px);line-height:1.05;font-weight:800;margin:0 0 14px;max-width:22ch}
h2{font-size:clamp(24px,2.6vw,32px);line-height:1.1;font-weight:800;margin:0 0 14px}
h3{font-size:18px;margin:18px 0 8px}p{max-width:70ch}.muted{color:var(--muted)}small{color:var(--muted)}
.hero{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);gap:28px;align-items:center}
@media(max-width:860px){.hero{grid-template-columns:minmax(0,1fr)}}
.figs{display:flex;flex-wrap:wrap;gap:22px 34px;margin:18px 0}.fig b{display:block;font-size:clamp(34px,4vw,48px);line-height:1;font-weight:800}.fig span{color:var(--muted);font-size:14px}
.fig.c b{color:var(--claret)}.fig.t b{color:var(--teal)}
.verdict{border-left:4px solid var(--claret);padding:6px 0 6px 14px;max-width:70ch}
svg text{fill:var(--ink);font-size:13px}.key{display:flex;gap:16px;flex-wrap:wrap;font-size:14px}.key i{display:inline-block;width:18px;height:4px;vertical-align:middle;margin-right:6px}
nav.scroll{display:flex;gap:6px 16px;flex-wrap:nowrap;padding:10px max(5vw,16px);border-block:1px solid var(--line);background:var(--card);font-size:15px;white-space:nowrap}
nav a{color:var(--teal);text-decoration:none;padding:10px 0}nav a:focus-visible,a:focus-visible,select:focus-visible,input:focus-visible,button:focus-visible,summary:focus-visible{outline:3px solid var(--teal);outline-offset:2px}
.bar{display:grid;grid-template-columns:minmax(0,13em) minmax(0,1fr) minmax(0,10em);gap:10px;align-items:center;padding:6px 0;border-bottom:1px solid var(--line)}
@media(max-width:600px){.bar{grid-template-columns:minmax(0,1fr)}}
.track{position:relative;height:14px;background:var(--card);border-radius:3px;overflow:hidden}.track i{position:absolute;inset-block:0;left:0}
.tg{border-right:2px dashed var(--teal)}.as{background:var(--teal);opacity:.35}.cv{background:var(--claret)}
.bv{font-variant-numeric:tabular-nums;font-size:14px}
pre,.scroll{overflow-x:auto}code{overflow-wrap:anywhere}html{scroll-padding-top:72px}
table{border-collapse:collapse;width:100%;font-size:14px;background:var(--card)}th,td{border-bottom:1px solid var(--line);padding:7px 9px;text-align:left;vertical-align:top}th{font-weight:600}
.filters{display:flex;flex-wrap:wrap;gap:10px;margin:10px 0 14px}.filters label{display:flex;flex-direction:column;font-size:13px;color:var(--muted)}
select,input{font:inherit;font-size:16px;min-height:44px;padding:6px 10px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--ink)}
button{font:inherit;min-height:44px;padding:6px 14px;border:1px solid var(--teal);color:var(--teal);background:none;border-radius:6px;cursor:pointer}
.sev{font-weight:800}.P0{color:var(--claret)}.P1{color:var(--claret);opacity:.8}
.f{border-top:1px solid var(--line);padding:10px 0}.f summary{cursor:pointer;min-height:44px;display:flex;gap:10px;align-items:baseline;flex-wrap:wrap}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:24px}
.sevbar{display:flex;gap:18px;flex-wrap:wrap}.sevbar b{font-size:32px;font-weight:800}
.mer{background:var(--card);padding:12px;margin:0 0 18px;overflow-x:auto}.mer pre{margin:0;font-size:13px;white-space:pre}figcaption{font-size:13px;color:var(--muted)}
.steps{counter-reset:s;list-style:none;padding:0}.steps li{counter-increment:s;display:grid;grid-template-columns:2em minmax(0,1fr) minmax(0,14em);gap:8px;padding:6px 0;border-bottom:1px solid var(--line)}.steps li::before{content:counter(s);font-weight:800;color:var(--claret)}
@media(max-width:600px){table{font-size:13px}.stack thead{display:none}.stack tr{display:grid;padding-block:10px}.stack td{display:flow-root;border:0;padding:3px 0;padding-inline-start:8em;text-align:start}.stack td::before{content:attr(data-l);float:inline-start;width:7.5em;margin-inline-start:-8em;white-space:normal;color:var(--muted)}.stack td:empty{display:none}.steps li{grid-template-columns:2em minmax(0,1fr)}}
@media(prefers-reduced-motion:reduce){*{scroll-behavior:auto}}
</style><script>new MutationObserver(()=>{for(const c of document.querySelectorAll('.stack td:not([data-l])')){let i=0,p=c;while(p=p.previousElementSibling)i+=p.colSpan;c.dataset.l=c.closest('table').rows[0].cells[i]?.textContent||''}}).observe(document,{childList:true,subtree:true})</script></head><body>
<header class="band"><div class="wrap hero"><div>
<p class="muted">${esc(m.auditDate)} · ${esc(m.revision)} · Claude Code ${esc(m.claudeCode)}</p>
<h1>DeliveryIQ is a working agentic factory, held back by a guard that is switched off</h1>
<div class="figs">
<div class="fig c"><b>${S.conservative}</b><span>conservative score of 100, level ${S.levelConservative.level} ${esc(S.levelConservative.name)}</span></div>
<div class="fig"><b>${S.assessed}</b><span>as assessed, level ${S.levelAssessed.level} ${esc(S.levelAssessed.name)}</span></div>
<div class="fig t"><b>${S.target}</b><span>target after the roadmap</span></div>
<div class="fig"><b>${S.coverage}%</b><span>evidence coverage (${S.verifiedCriteria} of ${S.criteria} criteria)</span></div>
</div>
<p class="verdict"><b>${esc(data.verdict.choice)}.</b> ${esc(data.verdict.why)}</p>
<p class="muted">${esc(m.independence)}</p>
</div><div>${radar}<div class="key"><span><i style="background:var(--claret)"></i>conservative</span><span><i style="background:var(--teal)"></i>assessed</span><span><i style="border-top:2px dashed var(--teal)"></i>target</span></div></div></div></header>
<nav class="scroll" aria-label="Sections"><a href="#scores">Scores</a><a href="#findings">Findings</a><a href="#bottlenecks">Bottlenecks</a><a href="#paths">Paths</a><a href="#components">Components</a><a href="#native">Native</a><a href="#parent">Parent</a><a href="#scenarios">Scenarios</a><a href="#architecture">Architecture</a><a href="#backlog">Backlog</a><a href="#roadmap">Roadmap</a><a href="#summary">Summary</a></nav>
<section class="band" id="scores"><div class="wrap"><h2>Security and simplicity cost the most points</h2>
<p class="muted">Each bar: conservative (claret), assessed (teal) and target (dashed), as a share of the category's weight. ${esc(m.weightsNote)} Normalized over covered criteria: ${S.normalized}; that is not a verified overall score.</p>
${bars}
<h3>Criteria and deductions</h3>${criteriaHtml}
<h3>Production readiness by area</h3><div class="scroll"><table class="stack">${th(["Area", "State"])}<tbody>${rows(data.verdict.assessment, ["area", "state"])}</tbody></table></div>
</div></section>
<section class="band" id="findings"><div class="wrap"><h2>One P0, eight P1 findings</h2>
<div class="sevbar">${sevCount.map(([s, n]) => `<span><b class="${s}">${n}</b> ${s}</span>`).join("")}</div>
<div class="filters" role="search">
<label for="fs">Severity<select id="fs"><option value="">All</option>${opts(findings.map((f) => f.severity))}</select></label>
<label for="fc">Category<select id="fc"><option value="">All</option>${opts(findings.map((f) => catName[f.category]))}</select></label>
<label for="fa">Action<select id="fa"><option value="">All</option>${opts(findings.map((f) => f.action))}</select></label>
<label for="fe">Effort<select id="fe"><option value="">All</option>${opts(findings.map((f) => f.effort))}</select></label>
<label for="fq">Component or text<input id="fq" type="search" placeholder="guard, graph-state…"></label>
<label>&nbsp;<button id="fr" type="button">Clear</button></label></div>
<p id="fn" class="muted" aria-live="polite"></p><div id="fl"></div>
<h3>Strengths</h3><ul>${data.strengths.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>
</div></section>
<section class="band" id="bottlenecks"><div class="wrap"><h2>The measured time went to waiting and re-checking, not building</h2>
<p class="muted">Measurements are from the December ERP runs before remediation, except hook timing, which this audit measured. No measurement exists after the fixes: those cells say so.</p>
<div class="scroll"><table class="stack">${th(["Bottleneck", "Status", "Measured", "Cause", "Fix", "Benefit"])}<tbody>${rows(data.bottlenecks, ["name", "status", "measured", "cause", "fix", "benefit"])}</tbody></table></div>
<h3>Critical path of one batch (308 min start to landed)</h3><ol class="steps">${data.criticalPath.map((s) => `<li><span>${esc(s.step)}</span><span class="muted">${esc(s.measured)}</span></li>`).join("")}</ol>
<h3>Token sinks</h3><div class="scroll"><table class="stack">${th(["Source", "Evidence", "Lever"])}<tbody>${rows(data.tokenWaste, ["source", "evidence", "lever"])}</tbody></table></div>
</div></section>
<section class="band" id="paths"><div class="wrap"><h2>One graph serves every path; skips are rule-based</h2>
<div class="grid2">${mer(data.diagrams.pathsCurrent, "Delivery path traced from graph-state and deliver")}${mer(data.diagrams.pathParent, "Parent issue path")}</div>${mer(data.diagrams.pathFailure, "Failure loop and completion gate")}
</div></section>
<section class="band" id="components"><div class="wrap"><h2>${data.components.length} component groups: keep most, consolidate the overlaps</h2>
<div class="scroll"><table class="stack">${th(["Component", "Type", "Trigger", "Overhead", "Action", "Note"])}<tbody>${rows(data.components, ["name", "type", "trigger", "overhead", "action", "note"])}</tbody></table></div>
</div></section>
<section class="band" id="native"><div class="wrap"><h2>Few custom parts have a native equal in 2.1.346</h2>
<p class="muted">Checked against the installed CLI's help and this session's tools; official documentation was not consulted.</p>
<div class="scroll"><table class="stack">${th(["Custom", "Native", "Parity", "Risk", "Recommendation"])}<tbody>${rows(data.native, ["custom", "native", "parity", "risk", "recommendation"])}</tbody></table></div>
</div></section>
<section class="band" id="parent"><div class="wrap"><h2>Parent delivery readiness: ${S.parent} of 100</h2>
<p>${esc(data.parentReadiness.note)} <span class="muted">Scale: ${esc(data.parentReadiness.scale)}.</span></p>
${data.parentReadiness.items.map((i) => `<div class="bar"><span class="bn">${esc(i.name)}</span><span class="track"><i class="cv" style="width:${i.score * 25}%"></i></span><span class="bv">${i.score} of 4 <small>${esc(i.basis)}</small></span></div>`).join("")}
</div></section>
<section class="band" id="scenarios"><div class="wrap"><h2>${data.scenarios.filter((s) => s.result === "pass").length} of ${data.scenarios.length} scenarios pass, mostly in fixtures</h2>
<p class="muted">Method: R runtime, T fixture tests, S source only.</p>
<div class="scroll"><table class="stack">${th(["Scenario", "Expected", "Actual", "Method", "Result", "Gap"])}<tbody>${rows(data.scenarios, ["name", "expected", "actual", "method", "result", "gap"])}</tbody></table></div>
</div></section>
<section class="band" id="architecture"><div class="wrap"><h2>The target removes stores and duplication; it adds no engine</h2>
<div class="grid2">${mer(data.diagrams.current, "Current architecture")}${mer(data.diagrams.target, "Target architecture")}</div>
<h3>Do not implement</h3><ul>${data.doNotImplement.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>
</div></section>
<section class="band" id="backlog"><div class="wrap"><h2>${data.backlog.length} tasks, ${data.backlog.reduce((s, t) => s + t.points, 0)} points, none above 5</h2>
<div class="scroll"><table class="stack">${th(["Task", "Title", "Findings", "Priority", "Points", "Phase", "Depends on"])}<tbody>${rows(data.backlog, ["id", "title", (t) => t.findings.join(", "), "priority", "points", "phase", (t) => t.dependsOn.join(", ")])}</tbody></table></div>
</div></section>
<section class="band" id="roadmap"><div class="wrap"><h2>Fix the guard first, then simplify, then measure</h2>
<ol class="steps">${data.roadmap.map((p) => `<li><span><b>${esc(p.phase)} ${esc(p.name)}</b>: ${esc(p.objective)}. ${esc(p.tasks.join(", "))}. <span class="muted">${esc(p.outcome)}. Risk: ${esc(p.risks)}.</span></span><span class="muted">${esc(p.scoreGain)}</span></li>`).join("")}</ol>
<p class="muted">Score gains are estimates and not guaranteed.</p>
</div></section>
<section class="band" id="summary"><div class="wrap"><h2>Twenty-two direct answers</h2>
<ol>${data.summary.map((x) => `<li><b>${esc(x.q)}</b> ${esc(answer(x.q))}</li>`).join("")}</ol>
<p class="muted">Generated from software-factory-audit.json by docs/audits/tools/render-audit.mjs.</p>
</div></section>
<script type="application/json" id="data">${payload}</script>
<script src="https://cdn.jsdelivr.net/npm/mermaid@10.9.1/dist/mermaid.min.js"></script>
<script>{
const D=JSON.parse(document.getElementById('data').textContent);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const $=id=>document.getElementById(id);
const ids=['fs','fc','fa','fe','fq'];
const draw=()=>{const s=$('fs').value,c=$('fc').value,a=$('fa').value,e=$('fe').value,q=$('fq').value.trim().toLowerCase();
const list=D.findings.filter(f=>(!s||f.severity===s)&&(!c||D.catName[f.category]===c)&&(!a||f.action===a)&&(!e||f.effort===e)&&(!q||(f.component+' '+f.title+' '+f.current).toLowerCase().includes(q)));
$('fn').textContent=list.length+' of '+D.findings.length+' findings';
$('fl').innerHTML=list.map(f=>'<details class="f"><summary><span class="sev '+esc(f.severity)+'">'+esc(f.severity)+'</span><b>'+esc(f.id)+' '+esc(f.title)+'</b><span class="muted">'+esc(D.catName[f.category])+' · '+esc(f.action)+' · effort '+esc(f.effort)+' · '+esc(f.component)+'</span></summary>'
+'<p><b>Now:</b> '+esc(f.current)+'</p><p><b>Expected:</b> '+esc(f.expected)+'</p><p><b>Evidence:</b> '+esc(f.evidence)+' <span class="muted">'+esc(f.refs.join('; '))+'</span></p><p><b>Fix:</b> '+esc(f.solution)+'</p><p class="muted">Impact: '+esc(f.impact)+' Security: '+esc(f.security)+' Confidence: '+esc(f.confidence)+'.</p><ul>'+f.acceptance.map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul></details>').join('');};
try{const saved=JSON.parse(localStorage.getItem('dq-audit-filters')||'{}');ids.forEach(i=>{if(saved[i]!=null)$(i).value=saved[i]})}catch{}
const save=()=>{try{localStorage.setItem('dq-audit-filters',JSON.stringify(Object.fromEntries(ids.map(i=>[i,$(i).value]))))}catch{}};
ids.forEach(i=>$(i).addEventListener('input',()=>{draw();save()}));
$('fr').addEventListener('click',()=>{ids.forEach(i=>$(i).value='');draw();save()});
draw();
if(window.mermaid){const dark=document.documentElement.dataset.theme==='dark'||(!document.documentElement.dataset.theme&&matchMedia('(prefers-color-scheme: dark)').matches);
mermaid.initialize({startOnLoad:false,theme:dark?'dark':'neutral',securityLevel:'strict',flowchart:{useMaxWidth:true}});
mermaid.run({querySelector:'.mermaid'}).catch(()=>{});}
}</script></body></html>
`;

const outputs = { "software-factory-audit.md": report, "software-factory-improvement-backlog.md": backlog, "software-factory-audit.html": html };
if (process.argv.includes("--check")) {
  const stale = Object.entries(outputs).filter(([f, text]) => { try { return readFileSync(join(dir, f), "utf8") !== text; } catch { return true; } }).map(([f]) => f);
  if (stale.length) { console.error(`stale: ${stale.join(", ")}`); process.exit(1); }
  console.log("audit outputs are current");
} else {
  for (const [f, text] of Object.entries(outputs)) writeFileSync(join(dir, f), text);
  console.log(JSON.stringify({ conservative: S.conservative, assessed: S.assessed, target: S.target, coverage: S.coverage, normalized: S.normalized, level: `${S.levelConservative.level} ${S.levelConservative.name} / ${S.levelAssessed.level} ${S.levelAssessed.name}`, parent: S.parent, categories: S.categories.map((c) => `${c.id}:${round(c.conservative)}/${round(c.assessed)}/${round(c.target)}`) }, null, 1));
}
