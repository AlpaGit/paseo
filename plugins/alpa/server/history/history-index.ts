import { mkdir, open, rm } from "node:fs/promises";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { IndexFile, IndexFileError, type Write } from "./index-file.js";
import { changedMessages } from "./feed.js";
import { spelledOut } from "./query.js";
import { messageText, type StoredRow } from "./render.js";
import { HistoryStore, type Conversation } from "./store.js";

/** What the user and the agents said, or everything else the agents did. */
export type Part = "said" | "steps";

/** Raise it when what is indexed changes: an index of another version is built again. */
const INDEX_VERSION = 2;
const words = (part: Part) => `
CREATE VIRTUAL TABLE ${part} USING fts5(
  text, content = '', contentless_delete = 1, detail = none,
  tokenize = 'unicode61 remove_diacritics 2'
);`;
/**
 * Only which message holds which word: no text, no position. What was said is apart from the
 * agents' steps, which are most of the text and are read only by who asks for them. `messageId`
 * packs a message's conversation and number in the row ID, so no other table is needed.
 */
const SCHEMA = `
CREATE TABLE indexed (
  scope_id INTEGER PRIMARY KEY, epoch TEXT NOT NULL,
  said INTEGER NOT NULL DEFAULT 0, steps INTEGER NOT NULL DEFAULT 0
);${words("said")}${words("steps")}
PRAGMA user_version = ${INDEX_VERSION};
`;
export const SEQ_SPAN = 2 ** 32;

/** The daemon runs on this thread: no more than this at once. */
const SLICE_MS = 8;
/** Someone who types searches again soon, and a thread takes 30 ms to start. */
const LINGER_MS = 10_000;

/**
 * Encoded data would fill the index with words nobody types. Looking back first keeps this linear:
 * a run is tried once, from its start.
 */
const ENCODED = /(?<![A-Za-z0-9+/=_-])[A-Za-z0-9+/=_-]{256,}/g;
/** What these tools answered is already in the messages they quote. */
export const READ_TOOL = "read_agent_history";
export const SEARCH_TOOL = "search_agent_history";

export function messageId(scopeId: number, seq: number): number {
  return scopeId * SEQ_SPAN + seq;
}

export function searchableText({ item, ...row }: StoredRow): string {
  if (
    item.type === "tool_call" &&
    [READ_TOOL, SEARCH_TOOL].some((tool) => item.name?.endsWith(tool))
  )
    return "";
  const { label, body } = messageText({ ...row, item });
  return item.type === "tool_call" ? `${label}\n${body}` : body;
}

export type Pace = () => Promise<void>;

/** Lets the daemon work between two slices. */
export function createPace(signal: AbortSignal): Pace {
  let start = performance.now();
  return async () => {
    if (performance.now() - start < SLICE_MS) return;
    await setImmediate();
    signal.throwIfAborted();
    start = performance.now();
  };
}

interface Indexed {
  scopeId: number;
  epoch: string;
  said: number;
  steps: number;
}

/** The index while it is open, and how far it goes in each conversation. */
export class OpenIndex {
  /** One search writes at a time, a conversation at a time. */
  private turn: Promise<unknown> = Promise.resolve();

  private constructor(
    readonly file: IndexFile,
    private readonly known: Map<number, Indexed>,
  ) {}

  static async open(filePath: string, history: string): Promise<OpenIndex> {
    const file = new IndexFile(filePath, history);
    try {
      // Losing the index costs one longer search, so nothing waits for the disk.
      await file.exec(
        "PRAGMA synchronous = OFF; PRAGMA journal_mode = WAL; PRAGMA temp_store = MEMORY",
      );
      const [stored] = await file.all<{ user_version: number }>("PRAGMA user_version");
      if (stored?.user_version !== INDEX_VERSION)
        await file.exec(
          "BEGIN; DROP TABLE IF EXISTS indexed; DROP TABLE IF EXISTS words; " +
            `DROP TABLE IF EXISTS said; DROP TABLE IF EXISTS steps;${SCHEMA}COMMIT`,
        );
      const known = await file.all<Indexed>(
        "SELECT scope_id AS scopeId, epoch, said, steps FROM indexed",
      );
      return new OpenIndex(file, new Map(known.map((entry) => [entry.scopeId, entry])));
    } catch (error) {
      await file.close().catch(() => undefined);
      throw error;
    }
  }

  /** How many recorded events of the conversations are not indexed yet. */
  lag(conversations: readonly Conversation[], part: Part): number {
    let events = 0;
    for (const conversation of conversations)
      events += Math.max(0, conversation.lastSeq - this.seen(conversation, part));
    return events;
  }

  /**
   * Indexes what is new in the conversations, in their order. Stopped at any point, the next call
   * goes on from there. `written` runs each time more can be found.
   */
  async catchUp(input: {
    conversations: readonly Conversation[];
    part: Part;
    pace: Pace;
    written?: () => Promise<void>;
  }): Promise<void> {
    for (const conversation of input.conversations) {
      if (this.seen(conversation, input.part) >= conversation.lastSeq) continue;
      const turn = this.turn.then(() => this.index({ ...input, conversation }));
      this.turn = turn.catch(() => undefined);
      await turn;
    }
  }

  /** `all` is every conversation there is. */
  async forgetDeleted(all: readonly Conversation[]): Promise<void> {
    const present = new Map(all.map((entry) => [entry.scopeId, entry.epoch]));
    // SQLite gives a deleted conversation's ID to a later one, which has another epoch.
    const gone = [...this.known.values()].filter(
      ({ scopeId, epoch }) => present.get(scopeId) !== epoch,
    );
    if (gone.length > 0) await this.forget(gone.map(({ scopeId }) => scopeId));
  }

  private seen({ scopeId, epoch }: Conversation, part: Part): number {
    const known = this.known.get(scopeId);
    return known?.epoch === epoch ? known[part] : 0;
  }

  private async forget(scopeIds: readonly number[]): Promise<void> {
    const spans = scopeIds.map((id) => [messageId(id, 0), messageId(id, SEQ_SPAN - 1)]);
    for (const scopeId of scopeIds) this.known.delete(scopeId);
    await this.file.write([
      { sql: "DELETE FROM said WHERE rowid BETWEEN ? AND ?", rows: spans },
      { sql: "DELETE FROM steps WHERE rowid BETWEEN ? AND ?", rows: spans },
      { sql: "DELETE FROM indexed WHERE scope_id = ?", rows: scopeIds.map((id) => [id]) },
    ]);
  }

  private async index({
    conversation,
    part,
    pace,
    written,
  }: Parameters<OpenIndex["catchUp"]>[0] & { conversation: Conversation }): Promise<void> {
    const { scopeId, epoch } = conversation;
    const known = this.known.get(scopeId);
    if (known && known.epoch !== epoch) await this.forget([scopeId]);
    const seen = this.seen(conversation, part);
    for await (const { messages, reached } of changedMessages(
      this.file,
      conversation,
      part,
      seen,
    )) {
      const texts: Write["rows"] = [];
      for (const { seq, row } of messages) {
        const text = searchableText(row).replace(ENCODED, " ");
        if (text) texts.push([messageId(scopeId, seq), spelledOut(text)]);
        await pace();
      }
      await this.file.write([
        { sql: `INSERT OR REPLACE INTO ${part} (rowid, text) VALUES (?, ?)`, rows: texts },
        {
          sql:
            `INSERT INTO indexed (scope_id, epoch, ${part}) VALUES (?, ?, ?) ` +
            `ON CONFLICT (scope_id) DO UPDATE SET ${part} = excluded.${part}`,
          rows: [[scopeId, epoch, reached]],
        },
      ]);
      const entry = this.known.get(scopeId) ?? { scopeId, epoch, said: 0, steps: 0 };
      this.known.set(scopeId, { ...entry, [part]: reached });
      await written?.();
      await pace();
    }
  }
}

function isDamage(error: unknown): boolean {
  return error instanceof IndexFileError && error.isDamaged;
}

/** The index file, open while someone searches. It can be deleted at any time. */
export class HistoryIndex {
  private readonly directory: string;
  private readonly history: string;
  private current: Promise<OpenIndex> | null = null;
  private users = 0;
  private idle: NodeJS.Timeout | undefined;

  constructor(home: string) {
    this.directory = path.join(home, "alpa");
    this.history = HistoryStore.fileOf(home);
  }

  async with<Result>(task: (index: OpenIndex) => Promise<Result>): Promise<Result> {
    this.users++;
    clearTimeout(this.idle);
    let used: OpenIndex | null = null;
    try {
      used = await this.opened();
      return await task(used);
    } catch (error) {
      if (!isDamage(error)) throw error;
      // Another search may have started it again already.
      if (used && (await this.current?.catch(() => null)) === used) {
        this.current = null;
        await this.remove(used);
      }
      return await task(await this.opened());
    } finally {
      this.users--;
      if (this.users === 0) this.idle = setTimeout(() => void this.close(), LINGER_MS).unref();
    }
  }

  async close(): Promise<void> {
    clearTimeout(this.idle);
    const closing = this.current;
    this.current = null;
    const index = await closing?.catch(() => null);
    await index?.file.close();
  }

  private async opened(): Promise<OpenIndex> {
    const opening = (this.current ??= this.start());
    try {
      return await opening;
    } catch (error) {
      if (this.current === opening) this.current = null;
      throw error;
    }
  }

  private async start(): Promise<OpenIndex> {
    try {
      return await this.openFile();
    } catch (error) {
      if (!isDamage(error)) throw error;
      await this.remove();
      return this.openFile();
    }
  }

  private async openFile(): Promise<OpenIndex> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const file = await open(this.file(), "a", 0o600);
    await file.close();
    return OpenIndex.open(this.file(), this.history);
  }

  private async remove(index?: OpenIndex): Promise<void> {
    await index?.file.close().catch(() => undefined);
    for (const suffix of ["", "-wal", "-shm"]) await rm(this.file() + suffix, { force: true });
  }

  private file(): string {
    return path.join(this.directory, "history-index.db");
  }
}
