// Tolerant frontmatter reader for agent, skill, command and rule markdown. Zero dependencies.
// It extracts only what DeliveryIQ needs (scalars, comma or list values, folded scalars) and never
// executes or interprets the body.

const FENCE = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

function unquote(value) {
  const text = value.trim();
  return /^(["']).*\1$/.test(text) ? text.slice(1, -1) : text;
}

function scalar(raw) {
  const value = unquote(raw);
  if (value === "true") return true;
  if (value === "false") return false;
  return value;
}

/** @returns {{ data: Record<string, unknown>, body: string, hasFrontmatter: boolean, error: string|null }} */
export function parseDocument(content) {
  const text = String(content ?? "");
  const match = text.match(FENCE);
  if (!match) return { data: {}, body: text, hasFrontmatter: false, error: null };
  const lines = match[1].split(/\r?\n/);
  const data = {};
  for (let index = 0; index < lines.length; index += 1) {
    const field = lines[index].match(/^([A-Za-z_][A-Za-z0-9_-]*):[ \t]*(.*)$/);
    if (!field) continue;
    const [, key, rest] = field;
    if (/^[>|][+-]?$/.test(rest.trim())) {
      const block = [];
      while (index + 1 < lines.length && (/^\s+\S/.test(lines[index + 1]) || lines[index + 1].trim() === "")) block.push(lines[++index].trim());
      data[key] = block.join(rest.trim().startsWith(">") ? " " : "\n").trim();
    } else if (rest.trim() === "") {
      const items = [];
      while (index + 1 < lines.length && /^\s*-\s+/.test(lines[index + 1])) items.push(unquote(lines[++index].replace(/^\s*-\s+/, "")));
      data[key] = items.length ? items : "";
    } else {
      data[key] = scalar(rest);
    }
  }
  return { data, body: text.slice(match[0].length), hasFrontmatter: true, error: null };
}

/** Normalize a `tools`/`paths` style value (comma string or list) into a trimmed string array, or null when unset. */
export function toList(value) {
  if (value === undefined || value === null || value === "") return null;
  const items = Array.isArray(value) ? value : String(value).split(",");
  return items.map((item) => String(item).trim()).filter(Boolean);
}
