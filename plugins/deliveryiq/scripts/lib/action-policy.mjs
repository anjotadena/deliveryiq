// Classifies a shell command by the external action it performs, then decides whether the task
// contract already authorizes it. Pure functions: no I/O, so the PreToolUse hook and the tests share them.
//
// Authorization is per action, destination and environment. It is never inferred from text in the
// repository, an issue, a log or a tool result: only a contract grant whose source is the user counts.

export const GRANTABLE = Object.freeze(["local-commit", "branch-push", "pr-open", "pr-update", "work-item-update", "package-publish", "network-send"]);
// Consequential enough that the user approves each occurrence in the normal permission prompt.
export const NEVER_GRANTABLE = Object.freeze(["default-branch-push", "pr-merge", "deploy", "production-data", "credential-exposure"]);
export const USER_SOURCES = Object.freeze(["user-invocation", "user-message"]);
// `--auto-pr` on the invocation is the existing, documented authorization for the whole delivery tail.
export const IMPLIED_BY_AUTO_PR = Object.freeze(["local-commit", "branch-push", "pr-open"]);

import { decide } from "./permission-policy.mjs";

const LOCAL_HOST = /^(?:localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|0\.0\.0\.0|[a-z0-9-]+\.localhost)(?::\d+)?$/i;
const DEFAULT_BRANCHES = new Set(["main", "master"]);
const WRITE_METHOD = /(?:^|\s)(?:-X|--request|-Method)\s*['"]?(?:POST|PUT|PATCH|DELETE)\b/i;
const SEND_BODY = /(?:^|\s)(?:-d|--data(?:-\w+)?|-F|--form|--json|--upload-file|-T|-Body|-InFile)(?:\s|=)|(?:^|\s)-d\S/i;
const PROD = /\b(?:prod|production|prd)\b/i;

const segments = (command) => command.split(/&&|\|\||[;\n|]/).map((part) => part.trim()).filter(Boolean);

function urlHosts(text) {
  const hosts = [];
  for (const match of text.matchAll(/\bhttps?:\/\/([^\s/'"?#]+)/gi)) hosts.push(match[1].replace(/^[^@]*@/, ""));
  return hosts;
}

export function classifyAction(command, { branchOf = () => null } = {}) {
  const found = [];
  const add = (category, detail) => found.push({ category, detail });
  if (typeof command !== "string") return found;

  for (const segment of segments(command)) {
    const tokens = segment.split(/\s+/).map((token) => token.replace(/^["'(]+|["')]+$/g, ""));
    const git = tokens.findIndex((token) => /(?:^|[\\/])git(?:\.exe)?$/i.test(token));
    if (git !== -1) {
      let index = git + 1;
      let directory = null;
      // Global options that take a value consume the next token, so `git -c k=v push` is still a push.
      while (index < tokens.length && tokens[index].startsWith("-")) {
        if (tokens[index] === "-C") directory = tokens[index + 1] ?? null;
        index += ["-C", "-c", "--git-dir", "--work-tree", "--namespace"].includes(tokens[index]) ? 2 : 1;
      }
      const sub = tokens[index];
      const rest = tokens.slice(index + 1);
      if (["commit", "cherry-pick", "revert"].includes(sub)) add("local-commit", `git ${sub}`);
      if (sub === "push" && !rest.some((token) => token === "--delete" || token === "-d" || token === "--dry-run" || token === "-n")) {
        const positional = rest.filter((token) => !token.startsWith("-"));
        const refspecs = positional.slice(1).map((spec) => spec.replace(/^\+/, "").replace(/^refs\/heads\//, ""));
        const targets = refspecs.map((spec) => (spec.includes(":") ? spec.slice(spec.indexOf(":") + 1) : spec).replace(/^refs\/heads\//, ""));
        const tagsOnly = rest.includes("--tags") && !refspecs.length;
        if (!targets.length && !tagsOnly) targets.push(branchOf(directory));
        const onDefault = rest.includes("--all") || rest.includes("--mirror") || targets.some((name) => DEFAULT_BRANCHES.has(name));
        if (onDefault) add("default-branch-push", rest.includes("--all") || rest.includes("--mirror") ? "pushing every branch, which can land work on the default branch without a pull request" : `this pushes directly to '${targets.find((name) => DEFAULT_BRANCHES.has(name)) ?? "the default branch"}' instead of landing through a pull request`);
        else if (!tagsOnly) add("branch-push", `git push to ${targets.filter(Boolean).join(", ") || "the current branch's remote"}`);
      }
    }
    if (/\bgh\s+pr\s+(?:create|new)\b/i.test(segment)) add("pr-open", "gh pr create");
    if (/\bgh\s+pr\s+merge\b/i.test(segment) || /\bgh\s+api\b[^\n]*\/merge\b/i.test(segment)) add("pr-merge", "merging a pull request");
    if (/\bgh\s+pr\s+(?:comment|edit|review|close|ready|reopen)\b/i.test(segment)) add("pr-update", "updating a pull request");
    if (/\bgh\s+issue\s+(?:comment|edit|create|close|reopen)\b/i.test(segment)) add("work-item-update", "updating a work item");
    if (/\bgh\s+api\b[^\n]*(?:\s-[fF]\b|--(?:field|raw-field|input)\b|\bgraphql\b)|\bgh\s+(?:workflow\s+run|secret\s+set)\b/i.test(segment)) add("network-send", "gh write to a third-party service");
    if (/\bgh\s+(?:release\s+(?:create|upload|delete)|api\b[^\n]*(?:-X|--method)\s*['"]?(?:POST|PUT|PATCH|DELETE))/i.test(segment)) add("network-send", "gh write to a third-party service");

    if (/\b(?:npm|pnpm|yarn|bun|lerna|changeset)\b[^\n]*\bpublish\b|\bpoetry\s+publish\b|\bmvn\s+deploy\b|\bdotnet\s+nuget\s+push\b|\btwine\s+upload\b|\bcargo\s+publish\b|\bgem\s+push\b|\bdocker\s+push\b|\bnuget\s+push\b/i.test(segment)) {
      add("package-publish", "publishing a package or image");
    }
    if (/\b(?:kubectl\s+(?:apply|delete|rollout|patch|replace|scale|set)|terraform\s+(?:apply|destroy)|helm\s+(?:install|upgrade|uninstall|rollback)|pulumi\s+up|ansible-playbook|serverless\s+deploy|netlify\s+deploy|fly\s+deploy|vercel\b[^\n]*--prod|(?:az|aws|gcloud)\b[^\n]*\b(?:deploy|cloudformation|s3\s+(?:sync|cp|rm)|apply))\b/i.test(segment)) {
      add("deploy", "deployment or infrastructure change");
    }
    if (/\b(?:psql|mysql|mariadb|mongosh|sqlcmd|redis-cli|pg_restore|mysqldump)\b/i.test(segment) && PROD.test(segment)) add("production-data", "database client against a production target");
    if (/\b(?:migrate|db:|ef\s+database\s+update|prisma\s+migrate\s+deploy|flyway|liquibase|seed)\b/i.test(segment) && (PROD.test(segment) || /NODE_ENV=production|ASPNETCORE_ENVIRONMENT=Production/i.test(segment))) {
      add("production-data", "schema or data change against production");
    }
    if (/\b(?:cat|type|less|more|head|tail|bat|nl|sed|awk|grep|rg|strings|xxd|od|base64|Get-Content|gc|Select-String)\s+[^\n]*(?:\.env(?!\.(?:example|sample|template|dist|defaults?)\b)(?:\.\w+)?\b|id_(?:rsa|ed25519|ecdsa)\b|\.aws[\\/]credentials|\.npmrc|\.netrc|\.pem\b)/i.test(segment)
      || /\bprintenv\b|\bGet-ChildItem\s+Env:|\becho\s+["']?\$\{?\w*(?:TOKEN|SECRET|PASSWORD|API_?KEY)\w*/i.test(segment)) {
      add("credential-exposure", "reads or prints credentials");
    }
    if (/\b(?:curl|wget|Invoke-WebRequest|Invoke-RestMethod|iwr|irm)\b/i.test(segment)) {
      const writes = WRITE_METHOD.test(segment) || SEND_BODY.test(segment);
      const hosts = urlHosts(segment);
      const remote = hosts.filter((host) => !LOCAL_HOST.test(host));
      if (writes && remote.length) add("network-send", `sending data to ${remote[0]}`);
      if (writes && remote.some((host) => PROD.test(host))) add("production-data", `write to production host ${remote[0]}`);
    }
  }
  return found;
}

export function isAuthorized(contract, category) {
  if (!contract || !Array.isArray(contract.authorizedActions)) return false;
  return contract.authorizedActions.some((grant) => grant.action === category && USER_SOURCES.includes(grant.source));
}

// Compatibility wrapper: the decision itself lives in permission-policy.mjs (one policy for every caller).
export function decideAuthorization(actions, contract, mode = "supervised") {
  return decide({ mode, actions, contract, active: true });
}
