import path from "node:path";
import { ownAgentId } from "../switch/a1pa-ids.js";
import { openDatabase, type Database, type Statement } from "./sqlite.js";
import type { StoredRow } from "./render.js";

/** The version of Paseo's timeline tables this file reads. */
const TIMELINE_VERSION = 2;

export class HistoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HistoryError";
  }
}

/** One conversation: an agent's own, or the one of a subagent its CLI started. */
export interface Conversation {
  scopeId: number;
  agentId: string;
  subagentId: string | null;
  epoch: string;
  lastSeq: number;
}

export interface Message {
  seq: number;
  /** The last recorded event of the message, which is how the app knows it. */
  seqEnd: number;
  row: StoredRow;
}

interface RowRecord {
  seq: number;
  seqEnd: number;
  type: string;
  row: string;
}

const CONVERSATION =
  "SELECT id AS scopeId, agent_id AS agentId, subagent_id AS subagentId, epoch, " +
  "next_seq - 1 AS lastSeq FROM timeline_scopes";
const ROW = "SELECT seq_start AS seq, seq_end AS seqEnd, item_type AS type, row FROM timeline_rows";
const ACTIVE = "scope_id = ? AND retired_by IS NULL";
/** What the user and the agents said. */
export const IS_SAID = "item_type IN ('user_message', 'assistant_message')";

/** Paseo keeps the text of a streamed message beside its row, one piece per event. */
function isStreamed(type: string): boolean {
  return type === "assistant_message" || type === "reasoning";
}

export function parseRow(row: string, pieces?: readonly string[]): StoredRow {
  const parsed = JSON.parse(row) as StoredRow;
  if (pieces) parsed.item.text = pieces.map((piece) => JSON.parse(piece) as string).join("");
  return parsed;
}

export function conversationAddress(conversation: Conversation): string {
  const { agentId, subagentId } = conversation;
  return subagentId === null ? agentId : `${agentId}/${subagentId}`;
}

/**
 * Paseo's own history, read from its database through a read-only connection. Rows that a rewind
 * took out of a conversation are left out, as in the app.
 */
export class HistoryStore {
  static fileOf(home: string): string {
    return path.join(home, "paseo.db");
  }

  private readonly statements = new Map<string, Statement>();

  private constructor(private readonly database: Database) {}

  static open(home: string): HistoryStore {
    const database = openDatabase(HistoryStore.fileOf(home), { readOnly: true });
    const stored = database
      .prepare("SELECT min_reader_version AS version FROM schema_versions WHERE module = ?")
      .get<{ version: number }>("timeline");
    if (stored && stored.version <= TIMELINE_VERSION) return new HistoryStore(database);
    database.close();
    throw new HistoryError(
      "This version of Paseo stores its history in a way this tool cannot read.",
    );
  }

  /** Opens Paseo's history for one task. */
  static async with<Result>(
    home: string,
    task: (store: HistoryStore) => Result | Promise<Result>,
  ): Promise<Result> {
    const store = HistoryStore.open(home);
    try {
      return await task(store);
    } finally {
      store.close();
    }
  }

  close(): void {
    this.database.close();
  }

  conversations(): Conversation[] {
    return this.prepare(CONVERSATION).all<Conversation>();
  }

  /** The agents' own conversations, without those of their CLI's subagents. */
  roots(): Conversation[] {
    return this.prepare(`${CONVERSATION} WHERE subagent_id IS NULL`).all<Conversation>();
  }

  /** The agent's conversation, then those of its CLI's subagents. */
  family(agentId: string): Conversation[] {
    return this.prepare(
      `${CONVERSATION} WHERE agent_id = ? ORDER BY subagent_id IS NOT NULL, id`,
    ).all<Conversation>(agentId);
  }

  /**
   * `address` is an agent ID, the unique start of one, or `<agent ID>/<subagent ID>`. The agent ID
   * can be the one its chat had in a1pa.
   */
  find(address: string): Conversation {
    const slash = address.indexOf("/");
    const agent = ownAgentId(slash === -1 ? address : address.slice(0, slash));
    const roots = this.prepare(
      `${CONVERSATION} WHERE subagent_id IS NULL AND agent_id >= ? AND agent_id < ? ` +
        "ORDER BY agent_id LIMIT 2",
    ).all<Conversation>(agent, `${agent}\u{10ffff}`);
    const [root] = roots;
    if (!agent || !root) throw new HistoryError(`No recorded conversation for agent "${address}".`);
    if (roots.length > 1 && root.agentId !== agent)
      throw new HistoryError(`"${agent}" starts several agent IDs. Give a longer one.`);
    if (slash === -1) return root;
    const child = this.prepare(
      `${CONVERSATION} WHERE agent_id = ? AND subagent_id = ?`,
    ).get<Conversation>(root.agentId, address.slice(slash + 1));
    if (!child) throw new HistoryError(`No recorded conversation for subagent "${address}".`);
    return child;
  }

  bounds({ scopeId }: Conversation): { first: number; last: number } | null {
    const edge = (order: "ASC" | "DESC") =>
      this.prepare(
        `SELECT seq_start AS seq FROM timeline_rows WHERE ${ACTIVE} ORDER BY seq_start ${order} LIMIT 1`,
      ).get<{ seq: number }>(scopeId);
    const first = edge("ASC");
    const last = edge("DESC");
    return first && last ? { first: first.seq, last: last.seq } : null;
  }

  *messagesFrom({ scopeId }: Conversation, seq: number): Generator<Message> {
    const rows = this.prepare(`${ROW} WHERE ${ACTIVE} AND seq_start >= ? ORDER BY seq_start`);
    for (const record of rows.iterate<RowRecord>(scopeId, seq)) yield this.message(scopeId, record);
  }

  /** Newest first. */
  *messagesBefore({ scopeId }: Conversation, seq: number): Generator<Message> {
    const rows = this.prepare(`${ROW} WHERE ${ACTIVE} AND seq_start < ? ORDER BY seq_start DESC`);
    for (const record of rows.iterate<RowRecord>(scopeId, seq)) yield this.message(scopeId, record);
  }

  /** Null once a rewind took the message out. */
  messageAt(scopeId: number, seq: number): Message | null {
    const record = this.prepare(`${ROW} WHERE ${ACTIVE} AND seq_start = ?`).get<RowRecord>(
      scopeId,
      seq,
    );
    return record ? this.message(scopeId, record) : null;
  }

  /** What a plugin's card holds now; null once it is gone. */
  card(agentId: string, pluginId: string, id: string): unknown {
    const record = this.prepare(
      "SELECT row FROM timeline_rows JOIN timeline_scopes ON timeline_scopes.id = scope_id " +
        "WHERE agent_id = ? AND subagent_id IS NULL AND retired_by IS NULL " +
        "AND identity = ? AND identity_live = 1",
    ).get<{ row: string }>(agentId, `${pluginId}/${id}`);
    return record ? (JSON.parse(record.row) as StoredRow).item.data : null;
  }

  /** The last thing said before a step, which stands above it in the app. */
  saidBefore(scopeId: number, seq: number): Message | null {
    const record = this.prepare(
      `${ROW} WHERE ${ACTIVE} AND ${IS_SAID} AND seq_start < ? ORDER BY seq_start DESC LIMIT 1`,
    ).get<RowRecord>(scopeId, seq);
    return record ? this.message(scopeId, record) : null;
  }

  /** Which tool call started which of the CLI's subagents, by call ID. */
  subagentCalls(agentId: string): Map<string, string> {
    const children = this.prepare(
      "SELECT subagent_id AS subagentId, json_extract(descriptor, '$.toolCallId') AS callId " +
        "FROM timeline_scopes WHERE agent_id = ? AND subagent_id IS NOT NULL",
    ).all<{ subagentId: string; callId: string | null }>(agentId);
    const calls = new Map<string, string>();
    for (const { subagentId, callId } of children)
      if (callId) calls.set(callId, `${agentId}/${subagentId}`);
    return calls;
  }

  private prepare(sql: string): Statement {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.database.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  private message(scopeId: number, { seq, seqEnd, type, row }: RowRecord): Message {
    if (!isStreamed(type)) return { seq, seqEnd, row: parseRow(row) };
    const pieces = this.prepare(
      "SELECT text_json AS piece FROM timeline_text WHERE scope_id = ? AND seq_start = ? ORDER BY seq",
    ).all<{ piece: string }>(scopeId, seq);
    return {
      seq,
      seqEnd,
      row: parseRow(
        row,
        pieces.map(({ piece }) => piece),
      ),
    };
  }
}
