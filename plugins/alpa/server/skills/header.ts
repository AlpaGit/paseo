/**
 * A skill file: a header (`name`, `description`, and ours `always` and `paths`) then the text, the
 * `SKILL.md` format of Claude Code and Codex. Read by hand as people write it: a byte order mark,
 * Windows line endings, quotes, folded and literal blocks, `paths` inline or as a list.
 */
export interface SkillFile {
  name: string | null;
  description: string;
  /** Followed in every task. */
  always: boolean;
  /** Followed where the project holds a file that matches one of these. */
  paths: string[];
  body: string;
}

export function parseSkill(source: string): SkillFile {
  const lines = source.replace(/^\ufeff/, "").split(/\r?\n/);
  const end = lines[0]?.trimEnd() === "---" ? lines.findIndex(isClosing) : -1;
  const header = end === -1 ? [] : lines.slice(1, end);
  const body = lines
    .slice(end + 1)
    .join("\n")
    .trim();
  const fields = readFields(header);
  return {
    name: scalar(fields.get("name")) || null,
    // A plain Markdown file names itself by its first line.
    description: scalar(fields.get("description")) || firstLine(body),
    always: scalar(fields.get("always")).toLowerCase() === "true",
    paths: list(fields.get("paths")),
    body,
  };
}

/** A paragraph or a list item on one line: the same Markdown, read by any width and lighter. */
export function unwrap(body: string): string {
  const lines: string[] = [];
  let fenced = false;
  let open = false;
  for (const line of body.split("\n")) {
    const text = line.trim();
    const fence = /^(?:```|~~~)/.test(text);
    if (fence) fenced = !fenced;
    const carriesOn =
      open && !fenced && text !== "" && !/^(?:[-*+>|#]|\d+[.)] |```|~~~)/.test(text);
    if (carriesOn) lines[lines.length - 1] += ` ${text}`;
    else lines.push(line);
    open = !fenced && !fence && text !== "" && !/^[#|]/.test(text);
  }
  return lines.join("\n");
}

function isClosing(line: string, index: number): boolean {
  return index > 0 && line.trimEnd() === "---";
}

function firstLine(body: string): string {
  const line = body.split("\n").find((candidate) => candidate.trim()) ?? "";
  return line.replace(/^#+\s*/, "").trim();
}

interface Field {
  value: string;
  /** The indented lines and list items that carry the value on. */
  more: string[];
}

function readFields(header: readonly string[]): Map<string, Field> {
  const fields = new Map<string, Field>();
  let current: Field | null = null;
  for (const line of header) {
    const key = /^([A-Za-z][\w-]*):(.*)$/.exec(line);
    if (key) {
      current = { value: key[2]!.trim(), more: [] };
      fields.set(key[1]!, current);
    } else if (line.trim() && !line.startsWith("#")) {
      current?.more.push(line.trim());
    }
  }
  return fields;
}

function scalar(field: Field | undefined): string {
  if (!field) return "";
  const { value, more } = field;
  if (/^[>|][+-]?$/.test(value)) return more.join(value.startsWith(">") ? " " : "\n");
  return unquote([value, ...more].join(" ").trim());
}

function list(field: Field | undefined): string[] {
  if (!field) return [];
  const { value, more } = field;
  const items = value
    ? splitItems(value.replace(/^\[|\]$/g, ""))
    : more.map((line) => line.replace(/^-\s*/, ""));
  return items.map((item) => unquote(item.trim())).filter(Boolean);
}

/** The items of an inline list. A comma inside quotes or braces belongs to its item. */
function splitItems(text: string): string[] {
  return text.match(/(?:"[^"]*"|'[^']*'|\{[^}]*\}|[^,])+/g) ?? [];
}

function unquote(text: string): string {
  return /^(["']).*\1$/s.test(text) && text.length > 1 ? text.slice(1, -1) : text;
}
