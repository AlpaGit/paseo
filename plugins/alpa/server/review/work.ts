import type { Message } from "../history/store.js";
import { shorten } from "./text.js";

/** What goes to the reviewer: it reads the files themselves for the rest. */
const WORDS = 8_000;
const DIFF_CHARS = 30_000;
const COMMANDS = 40;
const LINE_CHARS = 300;

type Item = Message["row"]["item"];

export interface Change {
  file: string;
  diff: string;
}

export interface Command {
  line: string;
  output: string;
  exitCode: number | null;
}

/** What an agent did over one or more turns, and what it says of it. */
export interface Work {
  /** Every message it got, each with who wrote it. */
  asked: string[];
  changes: Change[];
  commands: Command[];
  reply: string;
}

/** Commands that only look, whatever their arguments. Anything else may have done something. */
const LOOKING = new Set(
  "cat cd date dir echo env fd file find Get-ChildItem Get-Content Get-Location grep head hostname less ls printenv pwd rg Select-String sort stat tail tree type uniq wc where which whoami".split(
    " ",
  ),
);
const LOOKING_GIT = new Set(
  "blame branch describe diff grep log ls-files remote rev-parse shortlog show status".split(" "),
);

function onlyLooks(command: string): boolean {
  // A redirection writes; `2>&1` and `2>/dev/null` do not.
  if (/>(?!&|\s*(?:\/dev\/null|\$null|NUL)\b)/.test(command.replace(/"[^"]*"|'[^']*'/g, "")))
    return false;
  return command
    .split(/&&|\|\||[;|\n]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .every((part) => {
      const [name = "", ...words] = part.split(/\s+/);
      if (name === "git") return LOOKING_GIT.has(words.find((word) => !word.startsWith("-")) ?? "");
      if (name === "find" || name === "fd") return !/\s-(?:delete|exec|x)/.test(part);
      if (name === "sed") return !words.some((word) => /^-[a-z]*i/.test(word));
      return name === "" || LOOKING.has(name) || name === "sed";
    });
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

function lines(content: string, mark: "+" | "-"): string {
  return content ? content.replace(/^/gm, mark) : "";
}

function readChange(detail: Record<string, unknown>): Change | null {
  const file = text(detail.filePath);
  if (detail.type === "write") return { file, diff: lines(text(detail.content), "+") };
  if (detail.type !== "edit") return null;
  const parts = [lines(text(detail.oldString), "-"), lines(text(detail.newString), "+")];
  return { file, diff: text(detail.unifiedDiff) || parts.filter(Boolean).join("\n") };
}

/** Adds one message of the chat, in order. */
export function addToWork(work: Work, item: Item, author: string): void {
  if (item.type === "user_message") work.asked.push(`${author}: ${item.text ?? ""}`);
  if (item.type === "assistant_message") work.reply = item.text ?? "";
  // A call refused or failed before it ran did nothing.
  if (item.type !== "tool_call" || item.status !== "completed" || !item.detail) return;
  const change = readChange(item.detail);
  if (change) work.changes.push(change);
  if (item.detail.type !== "shell") return;
  const { command, output, exitCode } = item.detail;
  work.commands.push({
    line: text(command),
    output: text(output),
    exitCode: typeof exitCode === "number" ? exitCode : null,
  });
}

/** Whether there is something to review: a file changed, or a command that did more than look. */
export function didWork({ changes, commands }: Work): boolean {
  return changes.length > 0 || commands.some(({ line }) => !onlyLooks(line));
}

function describeChanges(changes: readonly Change[]): string {
  const files = [...new Set(changes.map(({ file }) => file))];
  let room = DIFF_CHARS;
  const diffs: string[] = [];
  for (const { file, diff } of changes) {
    if (diff.length > room) break;
    room -= diff.length;
    diffs.push(`${file}\n${diff}`);
  }
  const rest = changes.length - diffs.length;
  return [
    `Files it changed:\n${files.map((file) => `- ${file}`).join("\n")}`,
    `Its edits, in order:\n\n${diffs.join("\n\n")}`,
    rest > 0 ? `(${rest} more edits: read the files.)` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

function describeCommand({ line, output, exitCode }: Command): string {
  const said = output
    .split("\n")
    .map((part) => part.trim())
    .filter(Boolean);
  const first = said[0] ?? "(no output)";
  const last = said.length > 1 ? ` [...] ${said.at(-1)!.slice(0, LINE_CHARS)}` : "";
  const code = exitCode ? ` (exit code ${exitCode})` : "";
  return `- ${line.slice(0, LINE_CHARS)}${code}: ${first.slice(0, LINE_CHARS)}${last}`;
}

/** The reviewer gets the request, the change and the claims, never the agent's reasoning. */
export function reviewPrompt(work: Work, goal: string | null): string {
  const commands = work.commands.slice(-COMMANDS);
  return [
    'Review, adversarially, the work below. You are a fresh reviewer: you did not do it and you see none of its reasoning. Change nothing: read the files, run checks and tests that write nothing, and read their output. Start no other agent and ask no question. Find what does not match what was asked, what is missing, wrong, untested or broken, and check each claim of the reply for real. Reply with a numbered list of findings, the most serious first, each with its file and line and a concrete fix; reply "No findings." when there is none. Write in the language of the request.',
    goal && `The goal of this work:\n\n${goal}`,
    `What was asked (user: the user's words; work: a message of Paseo; note: anything else):\n\n${shorten(work.asked.join("\n\n"), WORDS)}`,
    work.changes.length > 0 && describeChanges(work.changes),
    commands.length > 0 &&
      `The commands it ran, each with the first and the last line of its output:\n\n${commands.map(describeCommand).join("\n")}`,
    `What its reply claims:\n\n${shorten(work.reply, WORDS)}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * How many findings a reply numbers: 0 when it starts with "No findings", null when it neither
 * numbers any nor says so. Lists inside a finding, and code, do not count.
 */
export function countFindings(reply: string): number | null {
  const bare = (line: string) => line.replace(/^[#*_\s]+/, "");
  const all = reply.split("\n");
  const first = all.find((line) => line.trim());
  if (first && /^no findings/i.test(bare(first))) return 0;
  let fenced = false;
  let count = 0;
  for (const line of all) {
    if (/^\s*(?:```|~~~)/.test(line)) fenced = !fenced;
    else if (!fenced && !/^\s{2,}/.test(line) && /^\d{1,3}[.)](?:\s|\*|$)/.test(bare(line)))
      count++;
  }
  return count || null;
}
