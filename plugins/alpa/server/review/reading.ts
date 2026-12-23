import { messageText } from "../history/render.js";
import type { Conversation, HistoryStore, Message } from "../history/store.js";
import { isWrittenByPlugin, isWrittenByUser } from "../message-origin.js";
import { shorten } from "./text.js";
import { addToWork, type Work } from "./work.js";

/** What a reviewer reads of a chat, in characters: about 25,000 tokens at most. */
const LATEST_CHARS = 70_000;
const EARLIER_CHARS = 24_000;
/** One message, its start and its end: a test's result is at the end of its output. */
const MESSAGE_CHARS = 6_000;

export interface Reading {
  /** What was said before, without the steps. */
  earlier: string;
  latest: string;
  /** Whether the agent called a tool in what was read. */
  worked: boolean;
}

/** Null for what is no evidence: thoughts, and the cards of the app. */
function describe({ row }: Message): string | null {
  const { item } = row;
  if (item.type === "reasoning" || item.type === "plugin") return null;
  const { label, body } = messageText(row);
  if (!body.trim()) return null;
  return `${label === "user" ? authorOf(row.item) : label}: ${shorten(body.trim(), MESSAGE_CHARS)}`;
}

function originOf({ type, clientMessageId: id }: Message["row"]["item"]) {
  return typeof id === "string" ? { type, clientMessageId: id } : { type };
}

function authorOf(item: Message["row"]["item"]): string {
  if (isWrittenByUser(originOf(item))) return "user";
  return isWrittenByPlugin(originOf(item)) ? "work" : "note";
}

/** The chat as a reviewer reads it, from its end: what came after `from` whole, before it said. */
export function readChat(store: HistoryStore, agentId: string, from: number): Reading {
  const chat = store.find(agentId);
  const latest: string[] = [];
  let room = LATEST_CHARS;
  let worked = false;
  for (const message of store.messagesBefore(chat, Number.MAX_SAFE_INTEGER)) {
    if (message.seq <= from) break;
    const text = describe(message);
    if (text === null) continue;
    if (text.length > room) {
      latest.push("[Older messages of this stretch left out.]");
      break;
    }
    worked ||= message.row.item.type === "tool_call";
    room -= text.length;
    latest.push(text);
  }
  return {
    earlier: readEarlier(store, chat, from + 1),
    latest: latest.toReversed().join("\n\n"),
    worked,
  };
}

function readEarlier(store: HistoryStore, chat: Conversation, before: number): string {
  const said: string[] = [];
  let room = EARLIER_CHARS;
  let message = store.saidBefore(chat.scopeId, before);
  while (message) {
    const text = describe(message);
    if (text !== null && text.length > room) break;
    if (text !== null) said.push(text);
    room -= text?.length ?? 0;
    message = store.saidBefore(chat.scopeId, message.seq);
  }
  return said.toReversed().join("\n\n");
}

/** Where the chat stands: what is written next comes after it. */
export function endOf(store: HistoryStore, agentId: string): number {
  return store.find(agentId).lastSeq;
}

/** Just before the last message of the user, from which the agent took the goal it sets. */
export function beforeLastRequest(store: HistoryStore, agentId: string): number {
  const chat = store.find(agentId);
  let message = store.saidBefore(chat.scopeId, Number.MAX_SAFE_INTEGER);
  while (message && !isWrittenByUser(originOf(message.row.item)))
    message = store.saidBefore(chat.scopeId, message.seq);
  return (message?.seq ?? 1) - 1;
}

export interface Stretch {
  /** Just before its first message. */
  from: number;
  work: Work;
  /** It answers a review: this plugin's report opened it. */
  answersReview: boolean;
  /** The user wrote in it. */
  hasUser: boolean;
}

/** What was done after `from`, or in the one turn that just ended. */
export function readStretch(
  store: HistoryStore,
  agentId: string,
  since: { from: number } | { turnId: string | null },
): Stretch {
  const chat = store.find(agentId);
  const newestFirst = store.messagesBefore(chat, Number.MAX_SAFE_INTEGER);
  const messages = [
    ...("from" in since ? after(newestFirst, since.from) : ofTurn(newestFirst, since.turnId)),
  ];
  const work: Work = { asked: [], changes: [], commands: [], reply: "" };
  const items = messages.toReversed().map(({ row }) => row.item);
  for (const item of items) addToWork(work, item, authorOf(item));
  return {
    from: (messages.at(-1)?.seq ?? chat.lastSeq + 1) - 1,
    work,
    answersReview: items.some((item) => isWrittenByPlugin(originOf(item), "review")),
    hasUser: items.some((item) => isWrittenByUser(originOf(item))),
  };
}

function* after(newestFirst: Iterable<Message>, from: number): Generator<Message> {
  for (const message of newestFirst) {
    if (message.seq <= from) return;
    yield message;
  }
}

/** Another turn may have started since. Without an id, it is the latest turn. */
function* ofTurn(newestFirst: Iterable<Message>, turnId: string | null): Generator<Message> {
  let wanted = turnId;
  let found = false;
  for (const message of newestFirst) {
    // The cards the app adds belong to no turn.
    const { turnId: own } = message.row as { turnId?: string };
    wanted ??= own ?? null;
    if (own === undefined ? !found : own !== wanted) {
      if (found) return;
      continue;
    }
    found = true;
    yield message;
  }
}
