// What a shell command actually does, as far as the PreToolUse guard needs to know. Zero dependencies.
//
// The guard used to match keywords anywhere in the command text, so a Python heredoc that edits Markdown
// mentioning `task-contract.mjs authorize` was treated as recording an authorization grant. This module
// separates what runs from what is only data:
//   * heredoc bodies fed to a data sink (cat, tee, ...) or to an interpreter that cannot start a process
//     are data; bodies fed to a shell (or an unknown program) are analyzed as commands;
//   * `bash -c "..."`, `sh -c`, `eval` and shell heredocs are analyzed recursively;
//   * an interpreter body (python, node, ...) that can start a process, or a body whose consumer is unknown,
//     cannot be established, so the guard keeps its checks on it (it is included as executable text).
// It is a conservative classifier, not a shell: when in doubt text stays executable.

const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish", "pwsh", "powershell", "cmd"]);
const INTERPRETERS = new Set(["python", "python3", "py", "node", "deno", "bun"]);
// Programs that only copy their input somewhere: a heredoc they read is data.
const DATA_SINKS = new Set(["cat", "tee", "wc", "head", "tail", "sort", "uniq", "base64", "clip", "pbcopy", "xclip", "printf", "echo"]);
const WRAPPERS = new Set(["sudo", "env", "command", "exec", "time", "nice", "nohup", "builtin", "&", "call"]);
// An interpreter body that can start a process can do anything a shell can.
const SPAWNS = /\b(?:subprocess|os\.(?:system|popen|exec\w*|spawn\w*|posix_spawn\w*)|pty\.spawn|child_process|execa|shelljs|Bun\.(?:spawn\w*|\$)|Deno\.(?:Command|run)|commands\.getoutput|ctypes|zx)\b|\b(?:execSync|execFileSync|spawnSync|Popen)\b/;
// PowerShell runs a here-string only through one of these.
const PS_EXECUTORS = /\b(?:Invoke-Expression|iex|Start-Process|Invoke-Command|ScriptBlock|EncodedCommand)\b|\|\s*&|\|\s*(?:python3?|py|node|deno|bun|pwsh|powershell|bash|sh|cmd)\b/i;

const name = (token) => token.replace(/^.*[\\/]/, "").replace(/\.exe$/i, "").toLowerCase();

/** Split one line-free command text into words, honoring quotes and backslash escapes. */
export function tokenize(text, { escapes = true } = {}) {
  const tokens = [];
  let current = "";
  let quote = null;
  let started = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (char === quote) quote = null;
      else if (escapes && char === "\\" && quote === '"' && index + 1 < text.length) current += text[(index += 1)];
      else current += char;
      continue;
    }
    if (char === "'" || char === '"') { quote = char; started = true; continue; }
    if (escapes && char === "\\" && index + 1 < text.length) { current += text[(index += 1)]; started = true; continue; }
    if (/\s/.test(char)) {
      if (started) tokens.push(current);
      current = "";
      started = false;
      continue;
    }
    current += char;
    started = true;
  }
  if (started) tokens.push(current);
  return tokens;
}

/** Split on unquoted ; && || | & and newlines. Each segment records whether it pipes into the next one. */
export function splitSegments(text, { escapes = true } = {}) {
  const segments = [];
  let current = "";
  let quote = null;
  let depth = 0;
  const flush = (pipe) => {
    if (current.trim()) segments.push({ text: current.trim(), pipe });
    current = "";
  };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (quote) {
      if (char === quote) quote = null;
      else if (escapes && char === "\\" && quote === '"') current += text[(index += 1)] ?? "";
      current += char;
      continue;
    }
    if (char === "'" || char === '"') { quote = char; current += char; continue; }
    if (escapes && char === "\\") { current += char + (text[(index += 1)] ?? ""); continue; }
    if (char === "$" && next === "(") { depth += 1; current += "$("; index += 1; continue; }
    if (char === ")" && depth > 0) { depth -= 1; current += char; continue; }
    if (depth === 0 && (char === "\n" || char === ";")) { flush(false); continue; }
    if (depth === 0 && char === "|") {
      if (next === "|") { flush(false); index += 1; } else flush(true);
      continue;
    }
    if (depth === 0 && char === "&") {
      if (next === "&") { flush(false); index += 1; continue; }
      // `2>&1`, `&>` and `>&` are redirections; `& cmd` is PowerShell's call operator, `cmd &` runs in background.
      if (/[<>]$/.test(current) || next === ">") { current += char; continue; }
      flush(false);
      continue;
    }
    current += char;
  }
  flush(false);
  return segments;
}

/** The program a simple command runs, after environment assignments and wrappers such as sudo or timeout. */
export function programOf(tokens) {
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index];
    if (/^[A-Za-z_][\w]*=/.test(token)) { index += 1; continue; }
    const base = name(token);
    if (WRAPPERS.has(base)) { index += 1; continue; }
    if (base === "timeout") { index += 2; while (tokens[index]?.startsWith("-")) index += 1; continue; }
    break;
  }
  return { program: tokens[index] === undefined ? null : name(tokens[index]), args: tokens.slice(index + 1), raw: tokens.slice(index) };
}

function heredocOpeners(line) {
  const openers = [];
  const pattern = /<<(-|~)?\s*(['"]?)([A-Za-z_][\w.-]*)\2/g;
  let match;
  while ((match = pattern.exec(line))) {
    if (line[match.index + 2] === "<") continue; // here-string <<<
    const before = line.slice(0, match.index);
    if ((before.match(/'/g)?.length ?? 0) % 2 === 1 && !/\$\(/.test(before)) continue; // inside single quotes
    openers.push({ index: match.index, strip: match[1] === "-", delimiter: match[3] });
  }
  return openers;
}

// Who reads a heredoc: the program just before `<<`, and every program it is piped into on that line.
function heredocConsumer(line, index) {
  const before = line.slice(0, index);
  const start = Math.max(before.lastIndexOf("$("), before.lastIndexOf("|"), before.lastIndexOf(";"), before.lastIndexOf("&&"), before.lastIndexOf("("));
  const own = programOf(tokenize(before.slice(start < 0 ? 0 : start + (before.startsWith("$(", start) || before.startsWith("&&", start) ? 2 : 1))));
  const programs = [own];
  const after = line.slice(index).replace(/^<<[-~]?\s*['"]?[\w.-]+['"]?/, "");
  const piped = after.split(/\|(?!\|)/).slice(1);
  for (const part of piped) programs.push(programOf(tokenize(part.split(/[;)]|&&|\|\|/)[0])));
  // A heredoc substituted into `bash -c "$(cat <<EOF ...)"` or `eval "$(...)"` is executed by that shell.
  const outer = start >= 0 && before.startsWith("$(", start) ? programOf(tokenize(before.slice(0, start).split(/[;|]|&&/).pop() ?? "")) : null;
  return { programs, outer };
}

/** Separate heredoc bodies from the command lines around them. */
export function extractHeredocs(command) {
  const lines = command.split(/\r?\n/);
  const outer = [];
  const bodies = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    outer.push(line);
    for (const opener of heredocOpeners(line)) {
      const body = [];
      let closed = false;
      while (index + 1 < lines.length) {
        index += 1;
        const candidate = opener.strip ? lines[index].replace(/^\t+/, "") : lines[index];
        if (candidate.trim() === opener.delimiter) { closed = true; break; }
        body.push(lines[index]);
      }
      bodies.push({ ...heredocConsumer(line, opener.index), body: body.join("\n"), closed });
    }
  }
  return { outer: outer.join("\n"), bodies };
}

function powershellHereStrings(command) {
  const bodies = [];
  const outer = command.replace(/@(['"])\r?\n([\s\S]*?)\r?\n\1@/g, (_, quote, body) => {
    bodies.push(body);
    return `@${quote}${quote}@`;
  });
  return { outer, bodies };
}

const interpreterInline = (program, args) => {
  const flags = program === "node" || program === "bun" ? ["-e", "--eval", "-p", "--print"] : program === "deno" ? ["eval"] : ["-c"];
  const at = args.findIndex((arg) => flags.includes(arg));
  return at >= 0 && args[at + 1] !== undefined ? args[at + 1] : null;
};

const shellInline = (program, args) => {
  if (program === "eval") return args.join(" ");
  if (program === "cmd") {
    const at = args.findIndex((arg) => /^\/[ck]$/i.test(arg));
    return at >= 0 ? args.slice(at + 1).join(" ") : null;
  }
  if (program === "pwsh" || program === "powershell") {
    const at = args.findIndex((arg) => /^-(?:c|command)$/i.test(arg));
    return at >= 0 ? args.slice(at + 1).join(" ") : null;
  }
  const at = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/i.test(arg));
  return at >= 0 && args[at + 1] !== undefined ? args[at + 1] : null;
};

/**
 * Analyze a command. Returns the text that actually executes (to match destructive or external-action
 * patterns against), every simple command found (top level and nested shell bodies), and the interpreter or
 * unknown bodies whose effect could not be established.
 * @param {string} command
 * @param {{ shell?: "bash"|"powershell" }} [options]
 */
export function analyzeCommand(command, { shell = "bash", depth = 0 } = {}) {
  const result = { executable: [], commands: [], opaque: [] };
  if (typeof command !== "string" || !command.trim() || depth > 4) return { executable: command ?? "", commands: [], opaque: [] };
  let outer = command;
  if (shell === "powershell") {
    const strings = powershellHereStrings(command);
    outer = strings.outer;
    if (PS_EXECUTORS.test(outer)) {
      for (const body of strings.bodies) result.opaque.push({ program: "powershell", body });
      result.executable.push(...strings.bodies);
    }
  } else {
    const heredocs = extractHeredocs(command);
    outer = heredocs.outer;
    for (const heredoc of heredocs.bodies) {
      const programs = heredoc.programs.map((entry) => entry.program).filter(Boolean);
      const viaShell = heredoc.outer && (SHELLS.has(heredoc.outer.program) || heredoc.outer.program === "eval" || heredoc.outer.program === "source");
      if (viaShell || programs.some((program) => SHELLS.has(program) || program === "source" || program === ".")) {
        absorb(result, analyzeCommand(heredoc.body, { shell: "bash", depth: depth + 1 }));
      } else if (programs.length && programs.every((program) => DATA_SINKS.has(program))) {
        // data: a file body, a PR description, a commit message
      } else if (programs.length && programs.every((program) => DATA_SINKS.has(program) || INTERPRETERS.has(program))) {
        const interpreter = programs.find((program) => INTERPRETERS.has(program));
        if (SPAWNS.test(heredoc.body)) {
          result.opaque.push({ program: interpreter, body: heredoc.body, spawns: true });
          result.executable.push(heredoc.body);
        } else {
          result.opaque.push({ program: interpreter, body: heredoc.body, spawns: false });
        }
      } else {
        result.opaque.push({ program: programs[0] ?? null, body: heredoc.body, unknown: true });
        result.executable.push(heredoc.body);
      }
    }
  }
  result.executable.unshift(outer);
  const escapes = shell !== "powershell";
  for (const segment of splitSegments(outer, { escapes })) {
    const tokens = tokenize(segment.text, { escapes });
    const parsed = programOf(tokens);
    if (!parsed.program) continue;
    result.commands.push({ ...parsed, text: segment.text, pipe: segment.pipe, shell });
    const shellBody = SHELLS.has(parsed.program) || parsed.program === "eval" ? shellInline(parsed.program, parsed.args) : null;
    if (shellBody) {
      absorb(result, analyzeCommand(shellBody, { shell: parsed.program === "pwsh" || parsed.program === "powershell" ? "powershell" : "bash", depth: depth + 1 }));
      continue;
    }
    if (INTERPRETERS.has(parsed.program)) {
      const body = interpreterInline(parsed.program, parsed.args);
      if (body !== null) result.opaque.push({ program: parsed.program, body, spawns: SPAWNS.test(body) });
    }
  }
  return { executable: result.executable.join("\n"), commands: result.commands, opaque: result.opaque };
}

function absorb(target, nested) {
  target.executable.push(nested.executable);
  target.commands.push(...nested.commands);
  target.opaque.push(...nested.opaque);
}

// ---------------------------------------------------------------------------------------------
// Authorization grants

const GRANT_SCRIPTS = /(?:task-contract|claude-config)\.mjs$/i;
const GRANT_WORDS = /\b(?:authorize|standing\s+grant|--auto-pr|--authorize|grant\s+--mode)\b/;

function grantOf(parsed) {
  const runtime = parsed.program && ["node", "bun", "deno"].includes(parsed.program);
  const words = runtime ? parsed.args : parsed.raw;
  const at = words.findIndex((word) => GRANT_SCRIPTS.test(word));
  if (at < 0) return null;
  const script = name(words[at]);
  const rest = words.slice(at + 1);
  const positional = rest.filter((word) => !word.startsWith("-"));
  if (script === "claude-config.mjs") return positional[0] === "grant" ? "claude-config grant" : null;
  if (positional[0] === "authorize") return "task-contract authorize";
  if (positional[0] === "standing" && positional[1] === "grant") return "task-contract standing grant";
  if (positional[0] === "init" && rest.some((word) => /^--(?:authorize|auto-pr)(?:=|$)/.test(word))) return "task-contract init with a grant";
  return null;
}

/**
 * Whether the command records an authorization grant. `certain` is an actual invocation; otherwise an
 * interpreter body that can start a process (or an unknown consumer) names a grant command, so its effect
 * cannot be established.
 */
export function grantIntent(analysis) {
  for (const command of analysis.commands) {
    const grant = grantOf(command);
    if (grant) return { kind: grant, certain: true };
  }
  for (const entry of analysis.opaque) {
    if ((entry.spawns || entry.unknown) && /(?:task-contract|claude-config)\.mjs/.test(entry.body) && GRANT_WORDS.test(entry.body)) {
      return { kind: `a ${entry.program ?? "script"} body that runs a grant command`, certain: false };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Protected records and permission controls

const RECORD_PATH = String.raw`\.claude[\\/]+(?:deliveryiq|asterweave)[\\/]+(?:contract|standing-authorization|authorization|state)\.json`;
const CONTROL_PATH = String.raw`(?:\.claude[\\/]+(?:settings(?:\.local)?\.json|plugins[\\/][^'"\s]*[\\/]hooks[\\/]hooks\.json)|managed-settings\.json)`;
/**
 * Authorization and approval records: written only by the DeliveryIQ scripts. `dir` matches the directories
 * that hold them and their ancestors: removing, moving or copying a tree onto one changes the records too.
 */
export const PROTECTED_RECORD = {
  path: new RegExp(String.raw`(?:^|[\\/])${RECORD_PATH}$`, "i"),
  literal: new RegExp(String.raw`(['"])[^'"\s\x60]*${RECORD_PATH}\1`, "gi"),
  dir: /(?:^|[\\/])\.claude(?:[\\/]+(?:deliveryiq|asterweave))?[\\/]*$/i,
};
/** Claude Code permission settings and installed plugin hook wiring. */
export const PERMISSION_CONTROL = {
  path: new RegExp(String.raw`(?:^|[\\/])${CONTROL_PATH}$`, "i"),
  literal: new RegExp(String.raw`(['"])[^'"\s\x60]*${CONTROL_PATH}\1`, "gi"),
  dir: /(?:^|[\\/])\.claude(?:[\\/]+plugins(?:[\\/][^'"\s]*)?)?[\\/]*$/i,
};

const WRITERS = new Set(["tee", "cp", "mv", "install", "ln", "rm", "del", "erase", "truncate", "dd", "rsync", "set-content", "add-content", "out-file", "copy-item", "move-item", "remove-item", "new-item", "clear-content", "rename-item"]);
const clean = (word) => word.replace(/^['"]|['"]$/g, "").replace(/^(?:of=|-(?:Path|LiteralPath|Destination|FilePath)[:=]?)/i, "");

// PowerShell aliases of the cmdlets above; cp, sc and ac mean other programs outside PowerShell.
const ALIASES = { copy: "copy-item", cpi: "copy-item", move: "move-item", mi: "move-item", ri: "remove-item", rd: "remove-item", rmdir: "remove-item", ni: "new-item", ren: "rename-item", rni: "rename-item", clc: "clear-content" };
const PS_ALIASES = { ...ALIASES, cp: "copy-item", mv: "move-item", rm: "remove-item", del: "remove-item", erase: "remove-item", sc: "set-content", ac: "add-content" };
const programIn = (command) => (command.shell === "powershell" ? PS_ALIASES : ALIASES)[command.program] ?? command.program;

// A copy reads its sources and writes its destination, but only a command whose every option is known is read
// that way: anything else (an unknown or abbreviated option, a link instead of a copy, a third positional
// argument to Copy-Item) treats every argument as written, as a move or a delete does. ln is not a copy: a
// link makes its source writable through the new name.
const GNU_COPY = {
  cp: {
    flags: "aAbdfHiLnPpRrTuvx",
    values: "St",
    long: ["archive", "attributes-only", "backup", "copy-contents", "debug", "dereference", "force", "interactive", "no-clobber", "no-dereference", "no-preserve", "no-target-directory", "one-file-system", "preserve", "recursive", "reflink", "remove-destination", "sparse", "strip-trailing-slashes", "update", "verbose"],
    longValues: ["suffix", "target-directory"],
  },
  install: { flags: "bCcDpsTv", values: "gmoSt", long: ["backup", "compare", "no-target-directory", "preserve-timestamps", "strip", "verbose"], longValues: ["group", "mode", "owner", "suffix", "target-directory"] },
  rsync: {
    flags: "aAcDEgHhIiKkLlmnOoPpqrSthuvWXxz",
    values: "e",
    long: ["archive", "checksum", "compress", "delete", "delete-after", "delete-before", "delete-during", "delete-excluded", "dry-run", "group", "human-readable", "itemize-changes", "links", "no-perms", "owner", "partial", "perms", "progress", "quiet", "recursive", "remove-source-files", "stats", "times", "update", "verbose"],
    longValues: ["chmod", "exclude", "exclude-from", "filter", "include", "include-from", "rsh"],
  },
};
const RECURSIVE = { cp: /[aRr]/, rsync: /[ar]/, install: /$^/ };
const COPY_ITEM = { values: ["Path", "LiteralPath", "Destination", "Filter", "Include", "Exclude", "Credential", "FromSession", "ToSession", "ErrorAction", "WarningAction"], switches: ["Recurse", "Force", "Container", "PassThru", "WhatIf", "Confirm", "Verbose"] };

/** A GNU-style copy's sources and destination, or null when an option is not one this parser knows. */
function parseGnuCopy(program, args) {
  const grammar = GNU_COPY[program];
  const operands = [];
  let destination = null;
  let recursive = false;
  let sourcesWritten = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--") { operands.push(...args.slice(index + 1)); break; }
    const long = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
    if (long) {
      const [, flag, attached] = long;
      if (grammar.longValues.includes(flag)) {
        const value = attached ?? args[++index];
        if (value === undefined) return null;
        if (flag === "target-directory") destination = value;
      } else if (grammar.long.includes(flag)) {
        if (flag === "recursive" || flag === "archive") recursive = true;
        if (flag === "remove-source-files") sourcesWritten = true;
      } else {
        return null;
      }
      continue;
    }
    if (/^-[^-]/.test(arg)) {
      for (let at = 1; at < arg.length; at += 1) {
        const letter = arg[at];
        if (grammar.values.includes(letter)) {
          const value = arg.slice(at + 1) || args[++index];
          if (value === undefined) return null;
          if (letter === "t") destination = value;
          break;
        }
        if (!grammar.flags.includes(letter)) return null;
        if (RECURSIVE[program].test(letter)) recursive = true;
      }
      continue;
    }
    operands.push(arg);
  }
  return { operands, destination, recursive, sourcesWritten };
}

/** A Copy-Item's sources and destination, or null for a parameter that is unknown or an ambiguous prefix. */
function parseCopyItem(args) {
  const named = { Path: [], Destination: null };
  const positional = [];
  let recursive = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const flag = /^-([A-Za-z]+)(?::(.*))?$/.exec(arg);
    if (!flag) { positional.push(arg); continue; }
    const prefix = flag[1].toLowerCase();
    const matches = [...COPY_ITEM.values, ...COPY_ITEM.switches].filter((param) => param.toLowerCase().startsWith(prefix));
    const param = matches.find((candidate) => candidate.toLowerCase() === prefix) ?? (matches.length === 1 ? matches[0] : null);
    if (!param) return null;
    if (COPY_ITEM.switches.includes(param)) { if (param === "Recurse") recursive = true; continue; }
    const value = flag[2] ?? args[++index];
    if (value === undefined) return null;
    if (param === "Path" || param === "LiteralPath") named.Path.push(...value.split(","));
    else if (param === "Destination") named.Destination = value;
  }
  if (!named.Path.length && positional.length) named.Path.push(...positional.shift().split(","));
  if (named.Destination == null && positional.length) named.Destination = positional.shift();
  if (positional.length) return null;
  return { operands: named.Path, destination: named.Destination, recursive, sourcesWritten: false };
}

/** The paths a copy writes, or null when it could not be parsed (then every argument counts as written). */
function copyDestinations(program, args) {
  const parsed = program === "copy-item" ? parseCopyItem(args) : parseGnuCopy(program, args);
  if (!parsed) return null;
  const { operands, recursive, sourcesWritten } = parsed;
  let destination = parsed.destination;
  if (destination == null) {
    if (operands.length < 2) return [];
    destination = operands.pop();
  }
  const base = clean(destination).replace(/[\\/]+$/, "");
  const written = [destination, ...operands.filter(Boolean).map((source) => `${base}/${clean(source).split(/[\\/]/).pop()}`)];
  if (sourcesWritten) written.push(...operands);
  // A tree's contents copied into the working directory can bring its own .claude directory.
  if (recursive && /^\.?$/.test(base) && operands.some((source) => /(?:^|[\\/])(?:\.|\*)?$/.test(clean(source)))) written.push(".claude");
  return written;
}

/** Whether a written path is a protected file, a directory that holds one, or a glob that can reach one. */
function covers(target, path) {
  if (target.path.test(path)) return true;
  if (!target.dir) return false;
  const glob = path.search(/[*?[{]/);
  return target.dir.test(glob < 0 ? path : path.slice(0, glob).replace(/[^\\/]*$/, ""));
}

const BODY_WRITES = /\b(?:write\w*|dump|rename\w*|replace|unlink\w*|remove|rmSync|copyFile\w*|Set-Content|Out-File)\b|\bopen\s*\([^)]*['"][wax+]/;

/** Paths matching `target` that a command writes, renames or deletes. Reads are not writes. */
export function writtenPaths(analysis, target) {
  const hits = new Set();
  for (const command of analysis.commands) {
    const program = programIn(command);
    const inPlace = (program === "sed" || program === "perl") && command.args.some((arg) => /^-[a-z]*i/i.test(arg) || arg === "--in-place");
    const copied = program in GNU_COPY || program === "copy-item" ? copyDestinations(program, command.args) : null;
    const written = copied ?? (WRITERS.has(program) || inPlace ? command.args : []);
    for (const arg of written) if (covers(target, clean(arg))) hits.add(clean(arg));
    for (const match of command.text.matchAll(/(?:^|[^<\d&])\d?>>?\|?\s*(['"]?)([^\s'";|&<>]+)\1/g)) if (covers(target, match[2])) hits.add(match[2]);
  }
  // An interpreter body that names the file as a whole string literal and writes files edits it directly.
  for (const entry of analysis.opaque) {
    if (!BODY_WRITES.test(entry.body)) continue;
    for (const match of entry.body.matchAll(target.literal)) hits.add(match[0].slice(1, -1));
  }
  return [...hits];
}

// ---------------------------------------------------------------------------------------------
// Read-only commands (strict mode asks before anything else)

const READ_ONLY = new Set(["ls", "dir", "cat", "type", "head", "tail", "less", "more", "wc", "grep", "rg", "egrep", "fgrep", "find", "tree", "pwd", "echo", "printf", "which", "where", "whoami", "date", "stat", "file", "diff", "cmp", "sort", "uniq", "cut", "jq", "test", "[", "true", "false", "basename", "dirname", "realpath", "get-content", "get-childitem", "get-item", "select-string", "test-path", "resolve-path", "get-location", "write-output", "write-host", "measure-object", "select-object", "where-object", "format-table", "format-list", "cd", "set-location", "sleep"]);
const GIT_READ = new Set(["status", "log", "diff", "show", "rev-parse", "ls-files", "ls-tree", "blame", "describe", "shortlog", "grep", "cat-file", "merge-base", "rev-list", "for-each-ref", "name-rev", "whatchanged", "reflog"]);
const GH_READ = /^(?:pr|issue|run|workflow|release|repo)\s+(?:view|list|status|checks|diff|watch)\b|^(?:auth\s+status|api\s+(?!.*(?:-X|--method|-f|-F|--field|--raw-field|--input|graphql)))/;

/** True only when every command is a known read: no writes, redirects, installs, builds or network writes. */
export function readOnly(analysis) {
  if (analysis.opaque.length) return false;
  return analysis.commands.length > 0 && analysis.commands.every((command) => {
    if (/(?:^|[^<\d&])\d?>>?(?!&)/.test(command.text.replace(/\d?>&\d|\d?>\s*\/dev\/null|\d?>\s*\$null|\d?>\s*NUL\b/gi, ""))) return false;
    const { program, args } = command;
    if (program === "git") {
      const sub = args.find((arg) => !arg.startsWith("-"));
      if (sub === "branch") return !args.some((arg) => /^-(?:d|D|m|M|c|C|f)$|^--(?:delete|move|copy|force|set-upstream)/.test(arg));
      if (sub === "remote" || sub === "config") return args.some((arg) => /^(?:-v|--get\S*|--list|-l|show|get-url)$/.test(arg));
      return GIT_READ.has(sub);
    }
    if (program === "gh") return GH_READ.test(args.join(" "));
    if (program === "find") return !args.some((arg) => /^-(?:delete|exec|execdir|ok|fprint\w*)$/.test(arg));
    if (program === "sed") return !args.some((arg) => /^-[a-z]*i|^--in-place/.test(arg));
    return READ_ONLY.has(program);
  });
}
