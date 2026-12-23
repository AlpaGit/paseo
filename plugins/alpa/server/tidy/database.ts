import { setImmediate, setTimeout } from "node:timers/promises";
import type { Database } from "./host.js";

/** Rows deleted together, and pages given back together: a few milliseconds of the daemon each. */
const ROWS = 1_000;
const PAGES = 512;
/**
 * After that much. Paseo empties SQLite's log from another thread, once a second: filled faster, it
 * would be emptied on the daemon's own, for seconds.
 */
const REST_MS = 50;

const TABLES = ["timeline_text", "timeline_source_ranges", "timeline_rows"] as const;

/**
 * Empties an agent's history a part at a time. Paseo deletes one in a single transaction, during
 * which the daemon answers nobody: seconds for a long chat. Its own delete ends the work.
 */
export async function clearHistory(database: Database, agentId: string): Promise<void> {
  const scopes = database.read((sql) =>
    sql.all<{ id: number }>("SELECT id FROM timeline_scopes WHERE agent_id = ?", agentId),
  );
  for (const { id } of scopes) {
    for (const table of TABLES) {
      const statement = `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE scope_id = ? LIMIT ${ROWS})`;
      while (database.write((sql) => Number(sql.run(statement, id).changes)) === ROWS) {
        await setTimeout(REST_MS);
      }
      await setImmediate();
    }
  }
}

function pragma(database: Database, name: "page_count" | "page_size" | "freelist_count"): number {
  return database.read((sql) => sql.get<Record<string, number>>(`PRAGMA ${name}`)?.[name] ?? 0);
}

/**
 * Gives the pages nothing uses back to the disk: the file is cut at SQLite's next checkpoint.
 * Answers how many bytes. A database made before Paseo asked for it keeps them for its next rows.
 */
export async function giveSpaceBack(database: Database): Promise<number> {
  let pages = pragma(database, "page_count");
  let given = 0;
  while (pragma(database, "freelist_count") > 0) {
    database.write((sql) => sql.exec(`PRAGMA incremental_vacuum(${PAGES})`));
    const now = pragma(database, "page_count");
    if (now >= pages) break;
    given += pages - now;
    pages = now;
    await setTimeout(REST_MS);
  }
  return given * pragma(database, "page_size");
}

const ROOTS =
  "FROM timeline_scopes s WHERE s.subagent_id IS NULL AND (?1 IS NULL OR s.agent_id = ?1)";

/**
 * The agents whose user wrote in them, or `agentId` alone. The apps give a message an id, and this
 * plugin's own ids start with `alpa-`; `unsigned` ones are what the import brought, or a schedule's
 * own prompt.
 */
export function findWritten(
  database: Database,
  agentId: string | null = null,
): { signed: Set<string>; unsigned: Set<string> } {
  const agents = (condition: string) =>
    new Set(
      database
        .read((sql) =>
          sql.all<{ id: string }>(
            `SELECT s.agent_id id ${ROOTS} AND EXISTS (SELECT 1 FROM timeline_rows r WHERE r.scope_id = s.id AND ${condition})`,
            agentId,
          ),
        )
        .map(({ id }) => id),
    );
  return {
    signed: agents("r.client_message_id IS NOT NULL AND r.client_message_id NOT LIKE 'alpa-%'"),
    unsigned: agents(
      "r.item_type = 'user_message' AND r.retired_by IS NULL AND r.client_message_id IS NULL",
    ),
  };
}
