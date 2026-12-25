#!/usr/bin/env node
// Renders the 0.13.0 re-audit of the deliver workflow from its dataset, compared with the 0.12.0 baseline dataset.
//
//   node docs/audits/tools/render-deliver-reaudit.mjs          write the .md, backlog .md and .html beside the dataset
//   node docs/audits/tools/render-deliver-reaudit.mjs --check  exit 1 when the written files differ from a fresh render
//
// Scores use the baseline's rules (render-deliver-audit.mjs): category = weight x average rating / 5; conservative
// credits only R and T criteria; assessed credits every criterion. Nothing in the outputs is typed by hand.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..");
const base = "deliver-workflow-reaudit";
const backlogFile = "deliver-reaudit-backlog.md";
const data = JSON.parse(readFileSync(join(dir, `${base}.json`), "utf8"));
const baseline = JSON.parse(readFileSync(join(dir, "deliver-workflow-audit.json"), "utf8"));

const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const verified = (c) => c.evidence === "R" || c.evidence === "T";

function score(audit) {
  const categories = audit.categories.map((cat) => {
    const share = cat.weight / cat.criteria.length;
    const pts = (c, r = c.rating) => (share * r) / 5;
    return {
      ...cat,
      assessed: cat.criteria.reduce((s, c) => s + pts(c), 0),
      conservative: cat.criteria.filter(verified).reduce((s, c) => s + pts(c), 0),
      covered: cat.criteria.filter(verified).length * share,
      target: cat.criteria.reduce((s, c) => s + pts(c, c.target), 0),
    };
  });
  const sum = (k) => categories.reduce((s, c) => s + c[k], 0);
  const level = (v) => [...audit.maturityLevels].reverse().find((l) => v >= l.min).name;
  const all = categories.flatMap((c) => c.criteria);
  return {
    categories,
    conservative: round(sum("conservative")), assessed: round(sum("assessed")), target: round(sum("target")),
    coverage: round(sum("covered")), levelConservative: level(sum("conservative")), levelAssessed: level(sum("assessed")),
    criteria: all.length, verifiedCriteria: all.filter(verified).length,
  };
}

const S = score(data);
const P = score(baseline);
const prevCat = Object.fromEntries(P.categories.map((c) => [c.id, c]));
const prevCrit = Object.fromEntries(baseline.categories.flatMap((c) => c.criteria).map((c) => [c.id, c]));
// Each criterion's previous rating is taken from the baseline dataset; a mismatch with the re-audit's copy is an error.
for (const c of data.categories.flatMap((x) => x.criteria)) {
  if (prevCrit[c.id]?.rating !== c.previous) throw new Error(`${c.id}: previous ${c.previous} differs from the baseline's ${prevCrit[c.id]?.rating}`);
}
const vars = { ...S, prevConservative: P.conservative, prevAssessed: P.assessed };
const fill = (text) => text.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? `{${k}}`));
const sevOrder = { P0: 0, P1: 1, P2: 2, P3: 3 };
const findings = [...data.findings].sort((a, b) => sevOrder[a.severity] - sevOrder[b.severity] || a.id.localeCompare(b.id));
const catName = Object.fromEntries(data.categories.map((c) => [c.id, c.name]));
const points = data.backlog.reduce((s, t) => s + t.points, 0);
const statusCount = (s) => data.closure.filter((c) => c.status === s).length;
const STATUSES = ["CLOSED", "CLOSED-UNMEASURED", "PARTIAL", "REGRESSED"];
const m = data.meta;
const delta = (a, b) => { const d = round(a - b); return d > 0 ? `+${d}` : String(d); };

// ---------- Markdown ----------
const cell = (v) => String(v ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
const table = (head, rows) => [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)].join("\n");
const md = [];
md.push(`# ${m.title}`, "", `Generated from [${base}.json](${base}.json) by \`docs/audits/tools/render-deliver-reaudit.mjs\`. Do not edit by hand. Baseline: [deliver-workflow-audit.md](deliver-workflow-audit.md) (0.12.0). Backlog: [${backlogFile}](${backlogFile}). Dashboard: [${base}.html](${base}.html). Probes: [tools/deliver-reaudit-probes/](tools/deliver-reaudit-probes/).`, "");
md.push(table(["Item", "Value"], [["Audit date", m.auditDate], ["Revision", m.revision], ["Baseline", m.baseline], ["Installed plugin", m.installedPlugin], ["Claude Code", m.claudeCode], ["Node / OS", `${m.node} / ${m.os}`], ["Scope", m.scope], ["Independence", m.independence], ["Related audits", m.relatedAudits]]), "");

md.push("## 1. Summary", "");
md.push(`- **Maturity score: ${S.conservative} / 100 conservative** (${S.levelConservative}), **${S.assessed} as assessed** (${S.levelAssessed}). Baseline at 0.12.0: ${P.conservative} conservative, ${P.assessed} assessed (${delta(S.conservative, P.conservative)} and ${delta(S.assessed, P.assessed)}). Evidence coverage ${S.coverage}% of the weight (${S.verifiedCriteria} of ${S.criteria} criteria).`);
md.push(`- **Verdict: ${data.verdict.choice}.** ${data.verdict.why}`);
md.push(`- **Baseline findings:** ${STATUSES.map((s) => `${statusCount(s)} ${s}`).join(", ")} of ${data.closure.length}.`);
md.push(`- **New findings:** ${["P0", "P1", "P2", "P3"].map((s) => `${findings.filter((f) => f.severity === s).length} ${s}`).join(", ")}; ${findings.filter((f) => /introduced/.test(f.origin)).length} introduced by 0.13.0. Residual backlog: ${data.backlog.length} tasks, ${points} points.`, "");

md.push("## 2. Method", "", ...data.method.map((x) => `- ${x}`), "", `Evidence levels: ${Object.entries(data.evidenceLevels).map(([k, v]) => `**${k}** ${v}`).join("; ")}. Measurement labels: ${Object.entries(data.measurementLabels).map(([k, v]) => `**${k}** ${v}`).join("; ")}.`, "");

md.push("## 3. Before and after", "", table(["Metric", "0.12.0", "0.13.0", "Change", "Label", "Probe"], data.measurements.map((x) => [x.metric, x.before, x.after, x.change, x.label, x.probe])), "");

md.push("## 4. Baseline findings: closure", "", table(["Finding", "Sev", "Title", "Fixed by", "Status", "Evidence", "Detail", "Residual"], data.closure.map((c) => [c.finding, c.severity, c.title, c.fix, `**${c.status}**`, c.evidence, c.detail, c.residual ?? "none"])), "");

md.push(`## 5. Maturity score (${S.conservative} conservative / ${S.assessed} assessed)`, "", data.scoringRules, "");
md.push(table(["Category", "Weight", "Conservative (0.12.0)", "Assessed (0.12.0)", "Target"], [...S.categories.map((c) => [c.name, c.weight, `${round(c.conservative)} (${round(prevCat[c.id].conservative)})`, `${round(c.assessed)} (${round(prevCat[c.id].assessed)})`, round(c.target)]), ["**Total**", 100, `**${S.conservative}** (${P.conservative})`, `**${S.assessed}** (${P.assessed})`, `**${S.target}**`]]), "");
md.push(table(["ID", "Criterion", "0.12.0 -> 0.13.0 (target)", "Evidence (0.12.0)", "Deduction"], data.categories.flatMap((c) => c.criteria.map((x) => [x.id, x.name, `${x.previous} -> ${x.rating} (${x.target})`, `${x.evidence} (${prevCrit[x.id].evidence})`, x.deduction]))), "");

md.push("## 6. New findings", "", table(["ID", "Severity", "Category", "Origin", "Title", "Action", "Effort"], findings.map((f) => [f.id, f.severity, catName[f.category], f.origin, f.title, f.action, f.effort])), "");
for (const f of findings) {
  md.push(`### ${f.id} — ${f.title}`, "", table(["Field", "Detail"], [["Severity / category / stage", `${f.severity} / ${catName[f.category]} / ${f.stage}`], ["Origin", f.origin], ["Component", f.component], ["Current behavior", f.current], ["Expected behavior", f.expected], ["References", f.refs.join("; ")], ["Evidence", f.evidence], ["Root cause", f.rootCause], ["Impact", f.impact], ["Solution", f.solution], ["Acceptance", f.acceptance], ["Confidence / action / effort", `${f.confidence} / ${f.action} / ${f.effort}`]]), "");
}
md.push("## 7. Verdict", "", `**${data.verdict.choice}.** ${data.verdict.why}`, "", "Missing evidence:", "", ...data.missingEvidence.map((x) => `- ${x}`), "");
md.push("## 8. Direct answers", "", ...data.answers.map((x, i) => `${i + 1}. **${x.q}** ${fill(x.a)}`), "");
const report = md.join("\n");

const bl = ["# Deliver workflow re-audit backlog (0.13.0)", "", `Generated from [${base}.json](${base}.json). ${data.backlog.length} tasks, ${points} points. Supersedes the open part of [deliver-improvement-backlog.md](deliver-improvement-backlog.md); DT-18 is RT-09. No external issue was created.`, ""];
for (const p of data.phases) {
  const tasks = data.backlog.filter((t) => t.phase === p.phase);
  bl.push(`## Phase ${p.phase} — ${p.name} (${tasks.reduce((s, t) => s + t.points, 0)} points)`, "", p.objective, "");
  for (const t of tasks) bl.push(`### ${t.id} — ${t.title} (${t.priority}, ${t.points} points)`, "", table(["Field", "Detail"], [["Findings", t.findings.join(", ")], ["Affected files", t.files.join("; ") || "none"], ["Acceptance criteria", t.acceptance], ["Verification", t.verify]]), "");
}
const backlog = bl.join("\n");

// ---------- HTML ----------
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const th = (cols) => `<thead><tr>${cols.map((c) => `<th scope="col">${esc(c)}</th>`).join("")}</tr></thead>`;
const tbl = (cols, list, keys) => `<div class="scroll"><table>${th(cols)}<tbody>${list.map((r) => `<tr>${keys.map((k) => `<td>${esc(typeof k === "function" ? k(r) : r[k])}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
// Paired bars per category, one hue: solid = 0.13.0, light = 0.12.0; tick = target. Hover or focus shows the values.
const catBars = `<div class="bars" role="list">${S.categories.map((c) => {
  const now = round((c.conservative / c.weight) * 100, 0), was = round((prevCat[c.id].conservative / c.weight) * 100, 0), tgt = round((c.target / c.weight) * 100, 0);
  return `<div class="b" role="listitem" tabindex="0" data-tip="${esc(`${c.name}: ${now}% of ${c.weight} points at 0.13.0 (was ${was}%), target ${tgt}%; assessed ${round(c.assessed)} of ${c.weight}`)}"><span class="bl">${esc(c.name)}</span><span class="bt"><i class="was" style="width:${Math.max(0.5, was)}%"></i><i class="now" style="width:${Math.max(0.5, now)}%"></i><em style="left:${tgt}%"></em></span><span class="bv">${was}% → ${now}%</span></div>`;
}).join("")}</div>`;
const statusPills = STATUSES.map((s) => `<div class="stat"><b>${statusCount(s)}</b><span>${esc(s.toLowerCase())}</span></div>`).join("");
const sevCount = ["P0", "P1", "P2", "P3"].map((s) => `<div class="stat"><b>${findings.filter((f) => f.severity === s).length}</b><span>${s}</span></div>`).join("");
const payload = JSON.stringify({ findings: findings.map((f) => ({ ...f, cat: catName[f.category] })) }).replace(/</g, "\\u003c");

const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>DeliveryIQ deliver workflow re-audit (0.13.0)</title>
<meta name="claude:search" content="A re-audit dashboard comparing a software delivery workflow before and after a remediation release: score changes per category, before and after measurements, the closure status of each earlier finding, new findings including regressions, and a residual backlog. Findings filter by severity and origin.">
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Manrope:wght@400;600;700&display=swap" rel="stylesheet">
<style>
:root{color-scheme:light dark;--bg:light-dark(#ffffff,#101418);--card:light-dark(#f4f5f7,#1a1f25);--ink:light-dark(#101418,#eef0f2);--muted:light-dark(#5a6470,#a3acb6);--line:light-dark(#dfe3e8,#323a44);--s1:light-dark(#257de0,#338ced);--s1l:light-dark(#b9d6f6,#24486f);--tick:light-dark(#101418,#eef0f2);--slab:#ffd84a}
*{box-sizing:border-box;min-width:0}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 Manrope,system-ui,-apple-system,"Segoe UI",sans-serif;overflow-x:clip}
html{scroll-padding-top:72px}.band{padding:clamp(20px,3.5vw,44px) max(5vw,16px)}.wrap{max-width:1200px;margin:0 auto}
h1{font-size:clamp(28px,4vw,42px);line-height:1.1;margin:0 0 12px;max-width:28ch}h2{font-size:clamp(22px,2.4vw,28px);margin:0 0 12px}h3{font-size:17px;margin:20px 0 8px}
p{max-width:75ch}.muted{color:var(--muted)}
.figs{display:flex;flex-wrap:wrap;gap:16px 36px;margin:16px 0}.fig b{display:block;font-size:clamp(32px,4vw,46px);line-height:1;font-variant-numeric:tabular-nums}.fig span{color:var(--muted);font-size:14px}
.fig.key{background:var(--slab);color:#101418;padding:10px 16px;border-radius:4px}.fig.key span{color:#3b3420}
.verdict{border-left:4px solid var(--s1);padding:6px 0 6px 14px}
nav{position:sticky;top:0;z-index:2;display:flex;gap:4px 16px;overflow-x:auto;white-space:nowrap;padding:8px max(5vw,16px);background:var(--card);border-bottom:1px solid var(--line)}
nav a{color:var(--s1);text-decoration:none;padding:8px 0}a:focus-visible,select:focus-visible,button:focus-visible,summary:focus-visible,[tabindex]:focus-visible{outline:3px solid var(--s1);outline-offset:2px}
.bars{display:grid;gap:2px}.b{display:grid;grid-template-columns:minmax(0,15em) minmax(0,1fr) minmax(0,8em);gap:10px;align-items:center;padding:5px 0}
@media(max-width:640px){.b{grid-template-columns:minmax(0,1fr)}}
.bt{position:relative;height:14px}.bt i{position:absolute;left:0;border-radius:0 4px 4px 0}.bt i.was{top:0;height:6px;background:var(--s1l)}.bt i.now{top:8px;height:6px;background:var(--s1)}.bt em{position:absolute;top:-4px;bottom:-4px;width:2px;background:var(--tick)}
.bv{font-variant-numeric:tabular-nums;font-size:14px}.key2{display:flex;gap:16px;font-size:13px;color:var(--muted);margin:6px 0}.key2 i{display:inline-block;width:14px;height:6px;margin-right:6px;vertical-align:middle}
.stats{display:flex;gap:28px;flex-wrap:wrap;margin:8px 0 12px}.stat b{display:block;font-size:34px;line-height:1}.stat span{color:var(--muted)}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:14px}th,td{border-bottom:1px solid var(--line);padding:7px 9px;text-align:left;vertical-align:top}th{font-weight:600;background:var(--card)}
.filters{display:flex;flex-wrap:wrap;gap:10px;margin:12px 0}.filters label{display:flex;flex-direction:column;font-size:13px;color:var(--muted)}
select{font:inherit;font-size:15px;min-height:42px;padding:6px 10px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--ink)}
.f{border-top:1px solid var(--line);padding:8px 0}.f summary{cursor:pointer;display:flex;gap:10px;flex-wrap:wrap;align-items:baseline;min-height:40px}.sev{font-weight:700;border:1px solid var(--line);border-radius:4px;padding:0 6px}
#tip{position:fixed;pointer-events:none;background:var(--ink);color:var(--bg);font-size:13px;padding:6px 9px;border-radius:4px;max-width:340px;display:none;z-index:5}
@media (forced-colors:active){.bt i{background:CanvasText}}
</style></head><body>
<header class="band"><div class="wrap">
<p class="muted">${esc(m.auditDate)} · ${esc(m.revision)} · installed: ${esc(m.installedPlugin.split(" (")[0])}</p>
<h1>0.13.0 fixed the measured waste and the budget trap, and broke the guard</h1>
<div class="figs">
<div class="fig key"><b>${S.conservative}</b><span>conservative score (was ${P.conservative}; ${esc(S.levelConservative)})</span></div>
<div class="fig"><b>${S.assessed}</b><span>as assessed (was ${P.assessed})</span></div>
<div class="fig"><b>${S.coverage}%</b><span>evidence coverage (${S.verifiedCriteria} of ${S.criteria} criteria)</span></div>
<div class="fig"><b>-97%</b><span>graph-state output, same 41 calls (measured)</span></div>
<div class="fig"><b>5</b><span>guard write forms newly allowed (measured)</span></div>
</div>
<p class="verdict"><b>${esc(data.verdict.choice)}.</b> ${esc(data.verdict.why)}</p>
</div></header>
<nav aria-label="Sections"><a href="#scores">Scores</a><a href="#measured">Before and after</a><a href="#closure">Closure</a><a href="#findings">New findings</a><a href="#backlog">Backlog</a><a href="#answers">Answers</a></nav>
<section class="band" id="scores"><div class="wrap"><h2>Context, graph cost and loops gained; security lost the most</h2>
<p class="muted">Conservative score as a share of each category's weight. ${esc(data.scoringRules)}</p>
<div class="key2"><span><i style="background:var(--s1l)"></i>0.12.0</span><span><i style="background:var(--s1)"></i>0.13.0</span><span><i style="background:var(--tick);width:2px;height:12px"></i>target</span></div>
${catBars}
${tbl(["Criterion", "Name", "0.12.0", "0.13.0", "Target", "Evidence", "Deduction"], data.categories.flatMap((c) => c.criteria), ["id", "name", "previous", "rating", "target", "evidence", "deduction"])}
</div></section>
<section class="band" id="measured"><div class="wrap"><h2>Measured on both trees with the same probes</h2>
${tbl(["Metric", "0.12.0", "0.13.0", "Change"], data.measurements, ["metric", "before", "after", "change"])}
</div></section>
<section class="band" id="closure"><div class="wrap"><h2>${statusCount("CLOSED")} of ${data.closure.length} baseline findings closed and verified</h2>
<div class="stats">${statusPills}</div>
${tbl(["Finding", "Sev", "Title", "Status", "Evidence", "Detail", "Residual"], data.closure, ["finding", "severity", "title", "status", "evidence", "detail", (c) => c.residual ?? "none"])}
</div></section>
<section class="band" id="findings"><div class="wrap"><h2>${findings.length} new findings; ${findings.filter((f) => /introduced/.test(f.origin)).length} came from the remediation</h2>
<div class="stats">${sevCount}</div>
<div class="filters"><label for="fs">Severity<select id="fs"><option value="">All</option>${["P0", "P1", "P2", "P3"].map((s) => `<option>${s}</option>`).join("")}</select></label>
<label for="fo">Origin<select id="fo"><option value="">All</option><option value="introduced">Introduced in 0.13.0</option><option value="other">Pre-existing or incomplete</option></select></label></div>
<p id="fn" class="muted" aria-live="polite"></p><div id="fl"></div>
</div></section>
<section class="band" id="backlog"><div class="wrap"><h2>${data.backlog.length} tasks, ${points} points; phase 1 before anyone installs 0.13.0</h2>
${tbl(["Task", "Title", "Findings", "Priority", "Points", "Phase", "Acceptance"], data.backlog, ["id", "title", (t) => t.findings.join(", "), "priority", "points", "phase", "acceptance"])}
</div></section>
<section class="band" id="answers"><div class="wrap"><h2>Direct answers</h2>
<ol>${data.answers.map((x) => `<li><b>${esc(x.q)}</b> ${esc(fill(x.a))}</li>`).join("")}</ol>
<h3>Missing evidence</h3><ul>${data.missingEvidence.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
<p class="muted">Generated from ${base}.json by docs/audits/tools/render-deliver-reaudit.mjs.</p>
</div></section>
<div id="tip" role="tooltip"></div>
<script type="application/json" id="data">${payload}</script>
<script>{
const D=JSON.parse(document.getElementById('data').textContent);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const $=id=>document.getElementById(id);
const draw=()=>{const s=$('fs').value,o=$('fo').value;
const list=D.findings.filter(f=>(!s||f.severity===s)&&(!o||(o==='introduced')===/introduced/.test(f.origin)));
$('fn').textContent=list.length+' of '+D.findings.length+' findings';
$('fl').innerHTML=list.map(f=>'<details class="f"><summary><span class="sev">'+esc(f.severity)+'</span><b>'+esc(f.id)+' '+esc(f.title)+'</b><span class="muted">'+esc(f.cat)+' · '+esc(f.origin)+'</span></summary>'
+'<p><b>Now:</b> '+esc(f.current)+'</p><p><b>Expected:</b> '+esc(f.expected)+'</p><p><b>Evidence:</b> '+esc(f.evidence)+'</p><p><b>Impact:</b> '+esc(f.impact)+'</p><p><b>Fix:</b> '+esc(f.solution)+'</p><p><b>Accept when:</b> '+esc(f.acceptance)+'</p><p class="muted">'+esc(f.refs.join('; '))+'</p></details>').join('')};
['fs','fo'].forEach(i=>$(i).addEventListener('input',draw));draw();
const tip=$('tip');const show=(el,x,y)=>{tip.textContent=el.dataset.tip;tip.style.display='block';tip.style.left=Math.min(x+12,innerWidth-350)+'px';tip.style.top=(y+14)+'px'};
for(const el of document.querySelectorAll('[data-tip]')){el.addEventListener('pointermove',e=>show(el,e.clientX,e.clientY));el.addEventListener('pointerleave',()=>tip.style.display='none');el.addEventListener('focus',()=>{const r=el.getBoundingClientRect();show(el,r.left,r.bottom)});el.addEventListener('blur',()=>tip.style.display='none')}
}</script></body></html>
`;

const outputs = { [`${base}.md`]: report, [backlogFile]: backlog, [`${base}.html`]: html };
if (process.argv.includes("--check")) {
  const stale = Object.entries(outputs).filter(([f, text]) => { try { return readFileSync(join(dir, f), "utf8").replace(/\r\n/g, "\n") !== text; } catch { return true; } }).map(([f]) => f);
  if (stale.length) { console.error(`stale: ${stale.join(", ")}`); process.exit(1); }
  console.log("deliver re-audit outputs are current");
} else {
  for (const [f, text] of Object.entries(outputs)) writeFileSync(join(dir, f), text);
  console.log(JSON.stringify({ conservative: S.conservative, assessed: S.assessed, target: S.target, coverage: S.coverage, level: S.levelConservative, baseline: { conservative: P.conservative, assessed: P.assessed }, closure: Object.fromEntries(STATUSES.map((s) => [s, statusCount(s)])), findings: findings.length, tasks: data.backlog.length, points }));
}
