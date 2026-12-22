import { mkdir, open, rm } from "node:fs/promises";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { IndexFile, IndexFileError } from "./index-file.js";
import { excerpt, type Query } from "./query.js";
import { messageText, type StoredRow } from "./render.js";
import type { Conversation, HistoryStore } from "./store.js";

/** Raise it when what is indexed changes: an index of another version is built again. */
const INDEX_VERSION = 1;
/**
 * Only which message holds which word: no text, no position. `messageId` packs a message's
 * conversation and number in the row ID, so no other table is needed.
 */
const SCHEMA = `
CREATE TABLE indexed (scope_id INTEGER PRIMARY KEY, epoch TEXT NOT NULL, seq INTEGER NOT NULL);
CREATE VIRTUAL TABLE words USING fts5(
  text, content = '', contentless_delete = 1, detail = none,
  tokenize = 'unicode61 remove_diacritics 2'
);
PRAGMA user_version = ${INDEX_VERSION};
`;
const SEQ_SPAN = 2 ** 32;

const MAX_HITS = 20;
/** What one search reads at most to check phrases, before it hands over a cursor. */
const MAX_READ_CHARS = 32_000_000;
/** What goes to the index at once, and how much of it one transaction takes. */
const BATCH_CHARS = 500_000;
const COMMIT_CHARS = 8_000_000;
const MATCHES_AT_ONCE = 500;
/** The daemon runs on this thread: no more than this at once. */
const SLICE_MS = 8;

/**
 * Encoded data would fill the index with words nobody types. Looking back first keeps this linear:
 * a run is tried once, from its start.
 */
const ENCODED = /(?<![A-Za-z0-9+/=_-])[A-Za-z0-9+/=_-]{256,}/g;
/** What these tools answered is already in the messages they quote. */
export const READ_TOOL = "read_agent_history";
export const SEARCH_TOOL = "search_agent_history";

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

function messageId(scopeId: number, seq: number): number {
  return scopeId * SEQ_SPAN + seq;
}

function searchableText({ item, ...row }: StoredRow): string {
  if (
    item.type === "tool_call" &&
    [READ_TOOL, SEARCH_TOOL].some((tool) => item.name?.endsWith(tool))
  )
    return "";
  const { label, body } = messageText({ ...row, item });
  return item.type === "tool_call" ? `${label}\n${body}` : body;
}

/** Lets the daemon work between two slices. */
function createPace(signal: AbortSignal): () => Promise<void> {
  let start = performance.now();
  return async () => {
    if (performance.now() - start < SLICE_MS) return;
    await setImmediate();
    signal.throwIfAborted();
    start = performance.now();
  };
}

/**
 * Finds words in the conversations through an index of its own, brought up to date by each search
 * and by nothing else. The index can be deleted at any time.
 */
export class HistorySearch {
  private readonly directory: string;
  /** Searches run one at a time: they write the same index. */
  private last: Promise<unknown> = Promise.resolve();

  constructor(home: string) {
    this.directory = path.join(home, "alpa");
  }

  search(store: HistoryStore, request: SearchRequest): Promise<SearchResult> {
    const result = this.last.then(() => this.run(store, request));
    this.last = result.catch(() => undefined);
    return result;
  }

  private async run(store: HistoryStore, request: SearchRequest): Promise<SearchResult> {
    try {
      return await this.runOnce(store, request);
    } catch (error) {
      if (!(error instanceof IndexFileError && error.isDamaged)) throw error;
      await this.remove();
      return this.runOnce(store, request);
    }
  }

  private async runOnce(store: HistoryStore, request: SearchRequest): Promise<SearchResult> {
    request.signal.throwIfAborted();
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const file = await open(this.file(), "a", 0o600);
    await file.close();
    const index = new IndexFile(this.file());
    const pace = createPace(request.signal);
    try {
      await prepareIndex(index);
      await update(index, store, request.within, pace);
      return await find(index, store, request, pace);
    } finally {
      await index.close();
    }
  }

  private file(): string {
    return path.join(this.directory, "history-index.db");
  }

  private async remove(): Promise<void> {
    for (const suffix of ["", "-wal", "-shm"]) await rm(this.file() + suffix, { force: true });
  }
}

async function prepareIndex(index: IndexFile): Promise<void> {
  // Losing the index costs one longer search, so nothing waits for the disk.
  await index.exec(
    "PRAGMA synchronous = OFF; PRAGMA journal_mode = WAL; PRAGMA temp_store = MEMORY",
  );
  const [stored] = await index.all<{ user_version: number }>("PRAGMA user_version");
  if (stored?.user_version === INDEX_VERSION) return;
  await index.exec(
    `BEGIN; DROP TABLE IF EXISTS indexed; DROP TABLE IF EXISTS words;${SCHEMA}COMMIT`,
  );
}

interface Indexed {
  scopeId: number;
  epoch: string;
  seq: number;
}

/** Drops what is gone, and gives how far each conversation left is indexed. */
async function forgetDeleted(
  index: IndexFile,
  conversations: readonly Conversation[],
  isPartial: boolean,
): Promise<Map<number, number>> {
  const present = new Map(conversations.map((entry) => [entry.scopeId, entry]));
  const known = new Map<number, number>();
  const gone: number[] = [];
  const states = await index.all<Indexed>("SELECT scope_id AS scopeId, epoch, seq FROM indexed");
  for (const { scopeId, epoch, seq } of states) {
    const conversation = present.get(scopeId);
    // SQLite gives a deleted conversation's ID to a later one, which has another epoch.
    if (conversation?.epoch === epoch) known.set(scopeId, seq);
    else if (conversation || !isPartial) gone.push(scopeId);
  }
  await index.run(
    "DELETE FROM words WHERE rowid BETWEEN ? AND ?",
    gone.map((scopeId) => [messageId(scopeId, 0), messageId(scopeId, SEQ_SPAN - 1)]),
  );
  await index.run(
    "DELETE FROM indexed WHERE scope_id = ?",
    gone.map((scopeId) => [scopeId]),
  );
  return known;
}

async function update(
  index: IndexFile,
  store: HistoryStore,
  within: readonly Conversation[] | undefined,
  pace: () => Promise<void>,
): Promise<void> {
  const conversations = within ?? store.conversations();
  await index.exec("BEGIN");
  const known = await forgetDeleted(index, conversations, within !== undefined);
  let batch: [number, string][] = [];
  let batched = 0;
  let uncommitted = 0;
  const flush = async () => {
    await index.run("INSERT OR REPLACE INTO words (rowid, text) VALUES (?, ?)", batch);
    uncommitted += batched;
    batch = [];
    batched = 0;
  };
  for (const { scopeId, epoch, lastSeq } of conversations) {
    const seen = known.get(scopeId) ?? 0;
    if (seen >= lastSeq) continue;
    for (const seq of store.changedAfter(scopeId, seen)) {
      const message = store.messageAt(scopeId, seq);
      const text = message ? searchableText(message.row).replace(ENCODED, " ") : "";
      if (text) batch.push([messageId(scopeId, seq), text]);
      batched += text.length;
      if (batched >= BATCH_CHARS) await flush();
      await pace();
    }
    await flush();
    await index.run("INSERT OR REPLACE INTO indexed (scope_id, epoch, seq) VALUES (?, ?, ?)", [
      [scopeId, epoch, lastSeq],
    ]);
    if (uncommitted >= COMMIT_CHARS) {
      await index.exec("COMMIT; BEGIN");
      uncommitted = 0;
    }
  }
  await index.exec("COMMIT");
}

/** The messages that hold every word, newest conversation first. */
async function* matchingIds(
  index: IndexFile,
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
      const page = await index.all<{ id: number }>(
        "SELECT rowid AS id FROM words WHERE words MATCH ? AND rowid BETWEEN ? AND ? " +
          "ORDER BY rowid DESC LIMIT ?",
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

async function find(
  index: IndexFile,
  store: HistoryStore,
  request: SearchRequest,
  pace: () => Promise<void>,
): Promise<SearchResult> {
  const conversations = new Map(
    (request.within ?? store.conversations()).map((entry) => [entry.scopeId, entry]),
  );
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
