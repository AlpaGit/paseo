/** Where Paseo runs a command: bash off Windows; there, PowerShell for a setup and cmd for a script. */
export type Shell = "bash" | "cmd" | "powershell";

/** The names of a1pa's variables, and Paseo's for each. */
export type Variables = ReadonlyMap<string, string>;

const VARIABLE = /\$(?:\{(A1PA_\w+)\}|(A1PA_\w+))/gu;

/** One word of a simple command, or what comes between two. */
const PIECES =
  /(?<space> +)|(?<and>&&)|(?<name>\$(?:\{A1PA_\w+\}|A1PA_\w+))|(?<plain>[\w./:=@,+-]+)|'(?<literal>[^'"%!^&|<>`$\r\n]*)'|"(?<quoted>(?:[^"\\$`%!\r\n]|\$(?:\{A1PA_\w+\}|A1PA_\w+))*)"/uy;

/** Commands bash has and Windows does not, or that PowerShell knows as something else. */
const UNIX_ONLY = new Set(
  (
    "bash cat chmod chown cp curl diff env exec export false find grep head kill ln ls make mkdir mv " +
    "nohup printf pwd rm rmdir sed set sh sleep sort source sudo tail tar tee test time touch true " +
    "unset wget which xargs"
  ).split(" "),
);

/**
 * A command of a1pa's, which runs them all in bash, as Paseo's shell for it takes it. Null when it
 * cannot be told for sure to do the same there.
 */
export function translate(command: string, shell: Shell, variables: Variables): string | null {
  if (shell === "bash") {
    let isKnown = true;
    const text = command.replace(VARIABLE, (whole, braced?: string, bare?: string) => {
      const name = variables.get(braced ?? bare ?? "");
      if (!name) isKnown = false;
      return name ? `$\{${name}}` : whole;
    });
    return isKnown && !text.includes("A1PA_") ? text : null;
  }
  const commands = splitCommands(command.trim(), variables);
  if (!commands) return null;
  const lines = commands.map((words) => (shell === "cmd" ? forCmd(words) : forPowerShell(words)));
  if (lines.includes(null)) return null;
  // Windows PowerShell has no `&&`.
  return lines.join(shell === "cmd" ? " && " : "; if (-not $?) { exit 1 }; ");
}

type Part = { text: string } | { variable: string };
interface Word {
  parts: Part[];
  isQuoted: boolean;
}

/** The words of each command of a line joined by `&&`; null for anything more than that. */
function splitCommands(line: string, variables: Variables): Word[][] | null {
  const commands: Word[][] = [[]];
  let word: Word | null = null;
  for (let at = 0; at < line.length; at = PIECES.lastIndex) {
    PIECES.lastIndex = at;
    const groups = PIECES.exec(line)?.groups;
    if (!groups) return null;
    if (groups.space !== undefined || groups.and !== undefined) {
      word = null;
      if (groups.and) commands.push([]);
      continue;
    }
    if (!word) {
      word = { parts: [], isQuoted: false };
      commands.at(-1)!.push(word);
    }
    const { literal, quoted } = groups;
    if (literal !== undefined || quoted !== undefined) word.isQuoted = true;
    const text = literal ?? quoted ?? groups.name ?? groups.plain ?? "";
    const parts = literal === undefined ? readParts(text, variables) : [{ text }];
    if (!parts) return null;
    word.parts.push(...parts);
  }
  return commands.every((words) => words.length > 0) ? commands : null;
}

function readParts(text: string, variables: Variables): Part[] | null {
  const parts: Part[] = [];
  let from = 0;
  for (const match of text.matchAll(VARIABLE)) {
    const variable = variables.get(match[1] ?? match[2] ?? "");
    if (!variable) return null;
    parts.push({ text: text.slice(from, match.index) }, { variable });
    from = match.index + match[0].length;
  }
  parts.push({ text: text.slice(from) });
  return parts;
}

/** The program a command runs, when it is one that Windows finds by the same name. */
function programOf([first]: readonly Word[]): string | null {
  const [part] = first!.parts;
  if (first!.isQuoted || first!.parts.length !== 1 || !part || !("text" in part)) return null;
  const isPortable = /^[\w.-]+$/u.test(part.text) && !UNIX_ONLY.has(part.text);
  return isPortable ? part.text : null;
}

function write(word: Word, variable: (name: string) => string): string {
  return word.parts.map((part) => ("text" in part ? part.text : variable(part.variable))).join("");
}

function forCmd(words: readonly Word[]): string | null {
  const program = programOf(words);
  if (!program) return null;
  const rest = words.slice(1).map((word) => {
    const text = write(word, (name) => `%${name}%`);
    return word.isQuoted ? `"${text}"` : text;
  });
  return [program, ...rest].join(" ");
}

function forPowerShell(words: readonly Word[]): string | null {
  const program = programOf(words);
  if (!program) return null;
  const rest = words.slice(1).map((word) => {
    const text = write(word, (name) => `$\{env:${name}}`);
    if (word.parts.some((part) => "variable" in part)) return `"${text}"`;
    // It splits `-a.b`, takes `@a` and `a,b` for its own, and keeps `--` to itself.
    return !word.isQuoted && /^(?:--?\w[\w-]*(?:=[\w./-]+)?|[\w][\w./=+-]*)$/u.test(text)
      ? text
      : `'${text}'`;
  });
  return [program, ...rest].join(" ");
}
