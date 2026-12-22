import { messageText, minute } from "./render.js";
import type { Conversation, HistoryStore, Message } from "./store.js";

/** About 5,000 tokens: under what every CLI takes from a tool in one answer. */
export const PAGE_CHARS = 20_000;

export interface PageRequest {
  /** First message to read. */
  from?: number;
  /** Read the messages that come before this one. Without either, the latest ones. */
  before?: number;
  /** Where to go on inside the first message, in characters. */
  offset?: number;
}

/** The end of a piece of `text`, moved so that it never cuts a character in two. */
function pieceEnd(text: string, end: number): number {
  const isSplit = end < text.length && /[\uD800-\uDBFF]/.test(text.charAt(end - 1));
  return isSplit ? end - 1 : end;
}

interface Piece {
  text: string;
  /** Where the rest of the message starts, when the page did not hold it all. */
  rest: number | null;
}

function piece(message: Message, subagents: ReadonlyMap<string, string>, offset: number): Piece {
  const { label, body } = messageText(message.row, subagents);
  const start = Math.min(offset, body.length);
  const end = pieceEnd(body, start + PAGE_CHARS);
  const from = start > 0 ? `, from character ${start}` : "";
  return {
    text: `#${message.seq} ${label}, ${minute(message.row.timestamp)}${from}\n${body.slice(start, end)}`,
    rest: end < body.length ? end : null,
  };
}

interface Shown {
  pieces: string[];
  seqs: number[];
  rest: number | null;
  /** The message that did not fit, when there is one. */
  next: number | null;
}

/** At least one message, then as many whole ones as the page holds. */
function fill(
  messages: Iterable<Message>,
  subagents: ReadonlyMap<string, string>,
  offset: number,
): Shown {
  const shown: Shown = { pieces: [], seqs: [], rest: null, next: null };
  let room = PAGE_CHARS;
  for (const message of messages) {
    const isFirst = shown.seqs.length === 0;
    const { text, rest } = piece(message, subagents, isFirst ? offset : 0);
    if (!isFirst && text.length > room) return { ...shown, next: message.seq };
    shown.pieces.push(text);
    shown.seqs.push(message.seq);
    if (rest !== null) return { ...shown, rest };
    room -= text.length;
  }
  return shown;
}

export interface Page {
  /** The messages, oldest first. */
  text: string;
  /** Where the page stands, and how to read on in both directions. */
  position: string;
}

export function readPage(
  store: HistoryStore,
  conversation: Conversation,
  { from, before = Number.MAX_SAFE_INTEGER, offset = 0 }: PageRequest,
): Page {
  const bounds = store.bounds(conversation);
  if (!bounds) return { text: "", position: "[No message yet.]" };
  const range = `#${bounds.first} to #${bounds.last}`;
  const isForward = from !== undefined;
  const { pieces, seqs, rest, next } = fill(
    isForward ? store.messagesFrom(conversation, from) : store.messagesBefore(conversation, before),
    store.subagentCalls(conversation.agentId),
    offset,
  );
  if (seqs.length === 0)
    return { text: "", position: `[No message there. The conversation goes from ${range}.]` };
  if (!isForward) pieces.reverse();

  const first = Math.min(...seqs);
  const last = Math.max(...seqs);
  const ways: string[] = [];
  if (rest !== null) ways.push(`Rest of #${last}: from=${last}, offset=${rest}.`);
  if (first > bounds.first) ways.push(`Older: before=${first}.`);
  if (last < bounds.last && rest === null) ways.push(`Newer: from=${isForward ? next : before}.`);
  if (last === bounds.last && rest === null) ways.push("This is the latest message.");
  return {
    text: pieces.join("\n\n"),
    position: `[#${first} to #${last} of ${range}. ${ways.join(" ")}]`,
  };
}
