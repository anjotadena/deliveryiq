// Shared builders for the configuration-intelligence suites. Not a test file.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export function tmp(label) {
  return mkdtempSync(join(tmpdir(), `deliveryiq-${label}-`));
}

export function put(root, path, content) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`);
  return file;
}

export function agent(name, description, { tools, body = "Follow the repository conventions." } = {}) {
  const toolLine = tools === undefined ? "" : `tools: ${tools}\n`;
  return `---\nname: ${name}\ndescription: ${description}\n${toolLine}---\n\n${body}\n`;
}

export function skill(name, description, { extra = "", body = "Do the work." } = {}) {
  return `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\n${body}\n`;
}

// An isolated Git repository so ownership and ignore checks behave as in a real clone.
export function gitRepo(label, files = {}, { ignoreState = true } = {}) {
  const root = tmp(label);
  const run = (...args) => {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test" } });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  };
  run("init", "-q");
  if (ignoreState) put(root, ".gitignore", ".claude/deliveryiq/\n.claude/asterweave/\n");
  for (const [path, content] of Object.entries(files)) put(root, path, content);
  return { root, git: run };
}

// A token-shaped value assembled at runtime so no literal secret exists in the source tree.
export const fakeToken = () => ["gh", "p_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("");
