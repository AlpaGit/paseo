import type { Part } from "./history-index.js";
import type { IndexFile } from "./index-file.js";
import type { StoredRow } from "./render.js";
import { IS_SAID, parseRow, type Conversation } from "./store.js";

/** Recorded events looked at together, and how much of their messages is read at once. */
const EVENTS_AT_ONCE = 4_000;
const READ_BYTES = 500_000;

export interface Batch {
  messages: { seq: number; row: StoredRow }[];
  /** Every event up to this one is in the batches so far. */
  reached: number;
}

/**
 * The messages of `part` written or changed after the event `seen`. A message keeps its number
 * while it grows, so an older one is found through Paseo's map from each event to its message.
 * All of it is read in the index's thread: on a cold disk it would hold the daemon.
 */
export async function* changedMessages(
  file: IndexFile,
  { scopeId, lastSeq }: Conversation,
  part: Part,
  seen: number,
): AsyncGenerator<Batch> {
  let from = seen;
  while (from < lastSeq) {
    const to = Math.min(lastSeq, from + EVENTS_AT_ONCE);
    const changed = await listChanged(file, { scopeId, part, from, to });
    let start = 0;
    while (start < changed.length) {
      let end = start;
      for (let bytes = 0; end < changed.length && bytes < READ_BYTES; end++)
        bytes += changed[end]!.bytes;
      const seqs = changed.slice(start, end).map(({ seq }) => seq);
      start = end;
      yield {
        messages: await readRows(file, scopeId, seqs),
        // They come in order: what is left starts after the last one.
        reached: start === changed.length ? to : Math.max(from, seqs.at(-1)!),
      };
    }
    if (changed.length === 0) yield { messages: [], reached: to };
    from = to;
  }
}

function listChanged(
  file: IndexFile,
  { scopeId, part, from, to }: { scopeId: number; part: Part; from: number; to: number },
): Promise<{ seq: number; bytes: number }[]> {
  const rows =
    "SELECT seq_start AS seq, octet_length(row) AS bytes FROM timeline_rows " +
    `WHERE scope_id = ?1 AND retired_by IS NULL AND ${part === "said" ? IS_SAID : `NOT ${IS_SAID}`}`;
  // An event joined to the one before it keeps the place of the first.
  return file.read(
    `${rows} AND seq_start > ?2 AND seq_start <= ?3 UNION ALL ` +
      `${rows} AND seq_start IN (SELECT row_seq_start FROM timeline_source_ranges ` +
      "WHERE scope_id = ?1 AND row_seq_start <= ?2 AND start_seq <= ?3 AND start_seq >= COALESCE(" +
      "(SELECT MAX(start_seq) FROM timeline_source_ranges WHERE scope_id = ?1 AND start_seq <= ?2), 0)) " +
      "ORDER BY seq",
    scopeId,
    from,
    to,
  );
}

async function readRows(file: IndexFile, scopeId: number, seqs: readonly number[]) {
  const rows = await file.read<{ seq: number; row: string; pieces: string }>(
    "SELECT seq_start AS seq, row, (SELECT json_group_array(text_json) FROM (SELECT text_json " +
      "FROM timeline_text AS piece WHERE piece.scope_id = timeline_rows.scope_id " +
      "AND piece.seq_start = timeline_rows.seq_start ORDER BY seq)) AS pieces " +
      "FROM timeline_rows WHERE scope_id = ? AND seq_start IN (SELECT value FROM json_each(?))",
    scopeId,
    JSON.stringify(seqs),
  );
  return rows.map(({ seq, row, pieces }) => {
    const texts = JSON.parse(pieces) as string[];
    return { seq, row: parseRow(row, texts.length > 0 ? texts : undefined) };
  });
}

/** When messages were written, by conversation; one a rewind took out has no time. */
export async function timesOf(
  file: IndexFile,
  messages: readonly (readonly [scopeId: number, seq: number])[],
): Promise<Map<number, number>> {
  const rows = await file.read<{ scopeId: number; time: string }>(
    "SELECT scope_id AS scopeId, json_extract(row, '$.timestamp') AS time FROM json_each(?) AS asked " +
      "CROSS JOIN timeline_rows ON scope_id = asked.value ->> 0 AND seq_start = asked.value ->> 1 " +
      "AND retired_by IS NULL",
    JSON.stringify(messages),
  );
  return new Map(rows.map(({ scopeId, time }) => [scopeId, Date.parse(time)]));
}

/** When each conversation's last message was written. */
export async function lastTimes(file: IndexFile): Promise<Map<number, number>> {
  const rows = await file.read<{ scopeId: number; time: string | null }>(
    "SELECT id AS scopeId, json_extract((SELECT row FROM timeline_rows WHERE scope_id = id " +
      "AND retired_by IS NULL ORDER BY seq_start DESC LIMIT 1), '$.timestamp') AS time " +
      "FROM timeline_scopes WHERE subagent_id IS NULL",
  );
  return new Map(rows.map(({ scopeId, time }) => [scopeId, time === null ? 0 : Date.parse(time)]));
}
