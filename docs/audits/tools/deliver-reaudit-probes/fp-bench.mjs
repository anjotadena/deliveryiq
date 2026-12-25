import { pathToFileURL } from "node:url";
const [root, repo, n] = process.argv.slice(2);
const { codeFingerprint } = await import(pathToFileURL(root + "/scripts/verification-registry.mjs").href);
const times = [];
for (let i = 0; i < Number(n); i++) { const t = performance.now(); codeFingerprint(repo); times.push(Math.round(performance.now() - t)); }
console.log(JSON.stringify({ root: root.split(/[\\/]/).slice(-3, -2)[0], times }));
