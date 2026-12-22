/**
 * a1pa's record of a tool call (its name, then its input as JSON) and of its result (plain text),
 * as the row Paseo draws. a1pa keeps both whole; here they are cut, since the steps of a few
 * hundred chats weigh ten times their words, and Paseo's database does not compress them.
 */
export interface Limits {
  input: number;
  output: number;
}

export const OPEN_CHAT: Limits = { input: 1_200, output: 600 };
/** Most of a1pa's chats are put away: their steps say what was done, and a1pa has the rest. */
export const ARCHIVED_CHAT: Limits = { input: 400, output: 200 };

export type ToolDetail =
  | { type: "shell"; command: string; cwd?: string; output?: string }
  | { type: "read"; filePath: string; content?: string }
  | { type: "write"; filePath: string; content?: string }
  | {
      type: "edit";
      filePath: string;
      oldString?: string;
      newString?: string;
      unifiedDiff?: string;
    }
  | { type: "search"; query: string; content?: string }
  | { type: "fetch"; url: string; result?: string }
  | { type: "plain_text"; label?: string; text?: string; icon?: "bot" | "sparkles" }
  | { type: "unknown"; input: unknown; output: unknown };

export interface ToolCall {
  name: string;
  detail: ToolDetail;
}

/** Its head and its tail, with how much was left out: an error is often at the end. */
export function cut(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const tail = Math.floor(limit / 3);
  const head = limit - tail;
  // Copied: a slice of a long string would keep the whole of it alive.
  const start = Buffer.from(text.slice(0, head)).toString();
  const end = Buffer.from(text.slice(-tail)).toString();
  return `${start}\n[${text.length - limit} characters left in a1pa]\n${end}`;
}

type Input = Record<string, unknown>;

function parseCall(text: string): { name: string; input: Input | string } {
  const at = text.search(/[\s{]/u);
  if (at < 0) return { name: text, input: {} };
  const name = text.slice(0, at);
  const rest = text.slice(at).trim();
  try {
    const input: unknown = JSON.parse(rest);
    if (typeof input === "object" && input !== null && !Array.isArray(input)) {
      return { name, input: input as Input };
    }
  } catch {
    // Not JSON: an older record, or a call cut by a stop. Its words are shown as they are.
  }
  return { name, input: rest };
}

function first(input: Input, ...names: string[]): string | undefined {
  for (const name of names) {
    const value = input[name];
    if (typeof value === "string" && value) return value;
    if (Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === "string")) {
      return value.join(" ");
    }
  }
  return undefined;
}

/** An agent of the Agent Client Protocol keeps its tool's own input one level down. */
function flatten(input: Input): Input {
  const inner = [input.input, input.rawInput, input.arguments, input.args].filter(
    (value): value is Input => typeof value === "object" && value !== null && !Array.isArray(value),
  );
  return inner.length === 0 ? input : Object.assign({}, input, ...inner);
}

function limited(value: string | undefined, limit: number): string | undefined {
  return value === undefined ? undefined : cut(value, limit);
}

function fileChange(input: Input, _output: string, limit: number): ToolDetail | null {
  const { changes } = input;
  if (!Array.isArray(changes) || changes.length === 0) return null;
  const files = changes as { path?: unknown; diff?: unknown }[];
  const [{ path }] = files as [{ path?: unknown }];
  if (typeof path !== "string") return null;
  const diff = files
    .map((file) => {
      const body = typeof file.diff === "string" ? file.diff : "";
      return files.length > 1 ? `${String(file.path)}\n${body}` : body;
    })
    .join("\n");
  return { type: "edit", filePath: path, unifiedDiff: cut(diff, limit) };
}

type Reader = (input: Input, output: string, limit: number) => ToolDetail | null;

function filePath(input: Input): string | undefined {
  return first(input, "file_path", "filePath", "path", "AbsolutePath", "TargetFile", "Path");
}

const shell: Reader = (input, output, limit) => {
  const command = first(input, "command", "cmd", "CommandLine", "commandLine");
  const cwd = first(input, "cwd", "Cwd");
  if (!command) return null;
  return { type: "shell", command: cut(command, limit), ...(cwd ? { cwd } : {}), output };
};

const read: Reader = (input, output) => {
  const file = filePath(input);
  return file ? { type: "read", filePath: file, content: output } : null;
};

const write: Reader = (input, _output, limit) => {
  const file = filePath(input);
  const content = first(input, "content", "Content", "CodeContent");
  return file ? { type: "write", filePath: file, content: limited(content, limit) } : null;
};

const edit: Reader = (input, _output, limit) => {
  const file = filePath(input);
  const before = first(input, "old_string", "TargetContent", "Target");
  const after = first(input, "new_string", "ReplacementContent", "Replacement");
  if (!file || (before === undefined && after === undefined)) return null;
  return {
    type: "edit",
    filePath: file,
    oldString: limited(before, limit / 2),
    newString: limited(after, limit / 2),
  };
};

const search: Reader = (input, output, limit) => {
  const query = first(input, "pattern", "query", "Query", "Pattern");
  return query ? { type: "search", query: cut(query, limit), content: output } : null;
};

const fetched: Reader = (input, output) => {
  const url = first(input, "url", "Url");
  return url ? { type: "fetch", url, result: output } : null;
};

/** By the names Claude Code, Codex and the Agent Client Protocol give their tools. */
const READERS = new Map<string, Reader>([
  ["bash", shell],
  ["powershell", shell],
  ["shell", shell],
  ["execute", shell],
  ["commandexecution", shell],
  ["read", read],
  ["imageview", read],
  ["write", write],
  ["edit", edit],
  ["filechange", fileChange],
  ["grep", search],
  ["glob", search],
  ["search", search],
  ["websearch", search],
  ["web_search", search],
  ["webfetch", fetched],
  ["fetch", fetched],
]);

export function readToolCall(call: string, result: string | null, limits: Limits): ToolCall {
  const { name, input } = parseCall(call);
  const output = cut(result ?? "", limits.output);
  if (typeof input !== "string") {
    const detail = READERS.get(name.toLowerCase())?.(flatten(input), output, limits.input);
    if (detail) return { name, detail };
  }
  const raw = typeof input === "string" ? input : JSON.stringify(input);
  // Whole when it is short, so the app can lay it out; else its words.
  const shown = raw.length <= limits.input ? input : cut(raw, limits.input);
  return { name, detail: { type: "unknown", input: shown, output } };
}
