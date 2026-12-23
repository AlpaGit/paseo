import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { FoundMessage, MessageSearchEvent } from "../../shared/history/contracts.js";
import {
  createPace,
  messageId,
  searchableText,
  SEQ_SPAN,
  type HistoryIndex,
  type OpenIndex,
  type Part,
} from "./history-index.js";
import { lastTimes, timesOf } from "./feed.js";
import { parseQuery, passage, type Passage, type Query } from "./query.js";
import type { Conversation, HistoryStore, Message } from "./store.js";

type Paseo = PluginHandlerContext["paseo"];

const MAX_HITS = 24;
/** A conversation about the word would fill the list alone. */
const HITS_PER_CONVERSATION = 3;
/** Messages looked at in one conversation: a rewind can have taken some out, or a phrase be absent. */
const READ_PER_CONVERSATION = 50;
/** Events the index can take in before anyone notices: the answer waits for them. */
const SOON_EVENTS = 500;
/** While the index is built, an answer replaces the last one this often. */
const AGAIN_MS = 1_000;

interface Place {
  conversation: Conversation;
  /** Its latest message with the words. */
  latest: number;
  match: string;
}

interface Agent {
  provider: string;
  workspaceId: string | null;
  title: string | null;
  project: string | null;
  isArchived: boolean;
}

/**
 * What the user finds from the palette: the messages of the agents' own conversations that hold
 * every word. While the index is built, answers come with what it has so far.
 */
export async function searchMessages(input: {
  history: HistoryIndex;
  store: HistoryStore;
  paseo: Paseo;
  query: string;
  part: Part;
  signal: AbortSignal;
  answer(event: MessageSearchEvent): Promise<void> | void;
}): Promise<void> {
  const { history, store, part, signal } = input;
  const query = parseQuery(input.query);
  if (!query) return input.answer({ messages: [], progress: null });
  await history.with(async (index) => {
    signal.throwIfAborted();
    await index.forgetDeleted(store.conversations());
    const conversations = store.roots();
    const total = conversations.reduce((sum, { lastSeq }) => sum + lastSeq, 0);
    const agents = new Map<string, Agent | null>();
    const given = new Map<number, FoundMessage[]>();
    const find = async () =>
      findMessages({
        index,
        store,
        paseo: input.paseo,
        conversations,
        query,
        part,
        agents,
        given,
        signal,
      });
    let answeredAt = -Infinity;
    const answerSoFar = async () => {
      if (performance.now() - answeredAt < AGAIN_MS) return;
      const lag = index.lag(conversations, part);
      if (lag === 0) return;
      await input.answer({ messages: await find(), progress: 1 - lag / total });
      answeredAt = performance.now();
    };
    if (index.lag(conversations, part) > SOON_EVENTS) await answerSoFar();
    await index.catchUp({
      conversations: await latestFirst(
        index,
        conversations.filter((conversation) => index.lag([conversation], part) > 0),
      ),
      part,
      pace: createPace(signal),
      written: answerSoFar,
    });
    await input.answer({ messages: await find(), progress: null });
  });
}

/** The user looks for what is recent, and waits less for it when it is indexed first. */
async function latestFirst(
  index: OpenIndex,
  conversations: readonly Conversation[],
): Promise<readonly Conversation[]> {
  if (conversations.length < 2) return conversations;
  const times = await lastTimes(index.file);
  const time = ({ scopeId }: Conversation) => times.get(scopeId) ?? 0;
  return [...conversations].sort((left, right) => time(right) - time(left));
}

/**
 * The conversations that hold every word, whole ones before longer ones, then the most recent.
 * Longer words are looked for only once the whole ones run out.
 */
async function* findPlaces(input: {
  index: OpenIndex;
  conversations: readonly Conversation[];
  query: Query;
  part: Part;
}): AsyncGenerator<Place> {
  const { index, query, part } = input;
  const conversations = new Map(input.conversations.map((entry) => [entry.scopeId, entry]));
  for (const match of query.whole === null ? [query.match] : [query.whole, query.match]) {
    const latest = await index.file.all<{ scopeId: number; id: number }>(
      `SELECT rowid >> 32 AS scopeId, MAX(rowid) AS id FROM ${part} WHERE ${part} MATCH ? GROUP BY 1`,
      match,
    );
    const places = latest.flatMap(({ scopeId, id }) => {
      const conversation = conversations.get(scopeId);
      return conversation ? [{ conversation, latest: id % SEQ_SPAN, match }] : [];
    });
    const times = await timesOf(
      index.file,
      places.map((place) => [place.conversation.scopeId, place.latest]),
    );
    // A message a rewind took out stays in the index, and its conversation can hold others.
    const time = ({ conversation }: Place) => times.get(conversation.scopeId) ?? 0;
    for (const place of places.sort((left, right) => time(right) - time(left))) {
      conversations.delete(place.conversation.scopeId);
      yield place;
    }
  }
}

async function findMessages(input: {
  index: OpenIndex;
  store: HistoryStore;
  paseo: Paseo;
  conversations: readonly Conversation[];
  query: Query;
  part: Part;
  /** Those met already. */
  agents: Map<string, Agent | null>;
  /** What earlier answers of this search gave, by conversation: a later one only adds to it. */
  given: Map<number, FoundMessage[]>;
  signal: AbortSignal;
}): Promise<FoundMessage[]> {
  const { index, store, query, part, agents, given, signal } = input;
  const pace = createPace(signal);
  const messages: FoundMessage[] = [];
  for await (const { conversation, latest, match } of findPlaces(input)) {
    signal.throwIfAborted();
    if (messages.length >= MAX_HITS) break;
    const { scopeId, agentId, epoch } = conversation;
    if (!agents.has(agentId)) agents.set(agentId, await readAgent(input.paseo, agentId));
    const agent = agents.get(agentId);
    if (!agent) continue;
    const found = given.get(scopeId) ?? [];
    given.set(scopeId, found);
    if (found.length === HITS_PER_CONVERSATION) {
      messages.push(...found);
      continue;
    }
    const ids = await index.file.all<{ id: number }>(
      `SELECT rowid AS id FROM ${part} WHERE ${part} MATCH ? AND rowid BETWEEN ? AND ? ` +
        "ORDER BY rowid DESC LIMIT ?",
      match,
      messageId(scopeId, 0),
      messageId(scopeId, latest),
      READ_PER_CONVERSATION,
    );
    for (const { id } of ids) {
      if (found.length === HITS_PER_CONVERSATION) break;
      if (found.some(({ seq }) => seq === id % SEQ_SPAN)) continue;
      const message = store.messageAt(scopeId, id % SEQ_SPAN);
      const place = message && passage(searchableText(message.row), query);
      await pace();
      if (!message || !place) continue;
      const target = part === "said" ? message : store.saidBefore(scopeId, message.seq);
      if (!target) continue;
      found.push({ ...agent, ...describe(message, target, place, part), agentId, epoch });
    }
    messages.push(...found);
  }
  return messages.slice(0, MAX_HITS);
}

function describe(message: Message, target: Message, found: Passage, part: Part) {
  const role = target.row.item.type === "user_message" ? ("user" as const) : ("assistant" as const);
  return {
    seq: message.seq,
    time: Date.parse(message.row.timestamp),
    excerpt: found.excerpt,
    author: part === "said" ? role : ("step" as const),
    target: { seq: target.seqEnd, role, text: part === "said" ? found.match : "" },
  };
}

/** Null for an agent that is gone, or that Paseo keeps out of its lists. */
async function readAgent(paseo: Paseo, agentId: string): Promise<Agent | null> {
  const found = await paseo.agents.ref(agentId).refresh();
  if (!found || found.agent.background || found.agent.internal) return null;
  const { provider, workspaceId = null, title, archivedAt } = found.agent;
  return {
    provider,
    workspaceId,
    title,
    project: found.project?.projectName ?? null,
    isArchived: Boolean(archivedAt),
  };
}
