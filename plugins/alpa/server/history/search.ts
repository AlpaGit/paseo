import {
  createPace,
  messageId,
  searchableText,
  SEQ_SPAN,
  type HistoryIndex,
  type OpenIndex,
  type Pace,
} from "./history-index.js";
import { excerpt, type Query } from "./query.js";
import { messageText } from "./render.js";
import type { Conversation, HistoryStore } from "./store.js";

const MAX_HITS = 20;
/** What one search reads at most to check phrases, before it hands over a cursor. */
const MAX_READ_CHARS = 32_000_000;
const MATCHES_AT_ONCE = 500;

export interface Hit {
  conversation: Conversation;
  seq: number;
  label: string;
  timestamp: string;
  excerpt: string;
}

export interface SearchResult {
  hits: Hit[];
  /** Where to go on, when there is more to look at. */
  cursor: number | null;
}

export interface SearchRequest {
  query: Query;
  /** The conversations to look in; every one without it. */
  within?: readonly Conversation[];
  cursor?: number;
  signal: AbortSignal;
}

/** What an agent finds: every message that holds the words, the agents' steps included. */
export async function searchHistory(
  history: HistoryIndex,
  store: HistoryStore,
  request: SearchRequest,
): Promise<SearchResult> {
  return history.with(async (index) => {
    request.signal.throwIfAborted();
    const pace = createPace(request.signal);
    const conversations = request.within ?? store.conversations();
    if (!request.within) await index.forgetDeleted(conversations);
    for (const part of ["said", "steps"] as const)
      await index.catchUp({ conversations, part, pace });
    return find({ index, store, request, conversations, pace });
  });
}

/** The messages that hold every word, newest conversation first. */
async function* matchingIds(
  index: OpenIndex,
  { query, within, cursor = Number.MAX_SAFE_INTEGER }: SearchRequest,
): AsyncGenerator<number> {
  const spans = within
    ? within
        .map(({ scopeId }) => scopeId)
        .sort((left, right) => right - left)
        .map((id) => ({ low: messageId(id, 0), high: messageId(id, SEQ_SPAN - 1) }))
    : [{ low: 0, high: Number.MAX_SAFE_INTEGER }];
  for (const { low, high } of spans) {
    let newest = Math.min(high, cursor - 1);
    while (newest >= low) {
      const page = await index.file.all<{ id: number }>(
        "SELECT rowid AS id FROM said WHERE said MATCH ?1 AND rowid BETWEEN ?2 AND ?3 UNION ALL " +
          "SELECT rowid AS id FROM steps WHERE steps MATCH ?1 AND rowid BETWEEN ?2 AND ?3 " +
          "ORDER BY id DESC LIMIT ?4",
        query.match,
        low,
        newest,
        MATCHES_AT_ONCE,
      );
      for (const { id } of page) yield id;
      const oldest = page.at(-1);
      if (!oldest || page.length < MATCHES_AT_ONCE) break;
      newest = oldest.id - 1;
    }
  }
}

async function find(input: {
  index: OpenIndex;
  store: HistoryStore;
  request: SearchRequest;
  conversations: readonly Conversation[];
  pace: Pace;
}): Promise<SearchResult> {
  const { index, store, request, pace } = input;
  const conversations = new Map(input.conversations.map((entry) => [entry.scopeId, entry]));
  const hits: Hit[] = [];
  let read = 0;
  for await (const id of matchingIds(index, request)) {
    if (hits.length === MAX_HITS || read >= MAX_READ_CHARS) return { hits, cursor: id + 1 };
    const conversation = conversations.get(Math.floor(id / SEQ_SPAN));
    const message = conversation && store.messageAt(conversation.scopeId, id % SEQ_SPAN);
    if (!conversation || !message) continue;
    const text = searchableText(message.row);
    read += text.length;
    const found = excerpt(text, request.query.terms);
    if (found !== null)
      hits.push({
        conversation,
        seq: message.seq,
        label: messageText(message.row).label,
        timestamp: message.row.timestamp,
        excerpt: found,
      });
    await pace();
  }
  return { hits, cursor: null };
}
