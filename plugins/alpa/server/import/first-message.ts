import { mkdir } from "node:fs/promises";
import {
  IMPORT_KEY,
  importMetadataSchema,
  type ImportMetadata,
} from "../../shared/import/contracts.js";
import type { AgentRecord, ImportHost, SessionHandle } from "./host.js";
import { requireRoom } from "./room.js";
import { agyHandle, copyAgySession, sessionNeed, type CliHomes } from "./sessions.js";

/** What a history written by a1pa is called where Paseo says which provider it came from. */
export const A1PA = "a1pa";

async function copy(
  record: AgentRecord,
  session: { cli: string; id: string; home: string },
  host: Pick<ImportHost, "copySession" | "hasSession">,
  homes: CliHomes,
): Promise<SessionHandle | null> {
  if (session.cli === "antigravity") {
    // A copy keeps its id, so there is one here: two chats a1pa forked from one session, and did
    // not answer in yet, would write to the same. The second goes with its history.
    if (await host.hasSession("antigravity", agyHandle(session.id).sessionId)) return null;
    return copyAgySession(session, homes.antigravity);
  }
  return host.copySession({ provider: session.cli, sessionId: session.id, cwd: record.cwd });
}

/** Two chats of one agy session must not both find it free. */
let lastAgyCopy: Promise<unknown> = Promise.resolve();

function afterOtherAgyCopies<T>(copyOne: () => Promise<T>): Promise<T> {
  const next = lastAgyCopy.then(copyOne, copyOne);
  lastAgyCopy = next.catch(() => undefined);
  return next;
}

/**
 * Gives an imported chat its session, once, before the first one it opens here: a copy of a1pa's,
 * so the two apps never write to the same one, or a new one that is given the history. A copy that
 * fails stops the message, which keeps the context within reach; sent again, and failing again, it
 * goes with the history.
 */
export async function prepareFirstMessage(
  agentId: string,
  host: Pick<ImportHost, "record" | "save" | "copySession" | "hasSession" | "startSegment">,
  homes: CliHomes,
): Promise<void> {
  const record = await host.record(agentId);
  const read = importMetadataSchema.safeParse(record?.metadata[IMPORT_KEY]);
  if (!record || !read.success || read.data.first === "done") return;
  const imported = read.data;
  const give = () => giveSession(record, imported, host, homes);
  await (imported.session?.cli === "antigravity" ? afterOtherAgyCopies(give) : give());
}

async function giveSession(
  record: AgentRecord,
  imported: ImportMetadata,
  host: Pick<ImportHost, "save" | "copySession" | "hasSession" | "startSegment">,
  homes: CliHomes,
): Promise<void> {
  // a1pa makes the folder of a chat that lost it, and so do we: no CLI starts without one.
  await mkdir(record.cwd, { recursive: true }).catch(() => undefined);

  let persistence: SessionHandle | null = null;
  if (imported.session) {
    try {
      await requireRoom([await sessionNeed(imported.session, homes)]);
      persistence = await copy(record, imported.session, host, homes);
    } catch (error) {
      if (imported.first === "waiting") {
        const failed = { ...imported, first: "failed" };
        await host.save({ ...record, metadata: { ...record.metadata, [IMPORT_KEY]: failed } });
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(
          `a1pa's session could not be copied (${reason}). Send the message again: if it still cannot, the chat goes on with its history instead.`,
          { cause: error },
        );
      }
      console.warn("[import] a session could not be copied, its history is given instead", error);
    }
  }
  const context = persistence ? imported.context : "history";
  // Before the record says it is done: a stop in between gives the history twice, never not at all.
  if (context !== "session") await host.startSegment(record.id, A1PA);
  const done = { ...imported, first: "done", context };
  await host.save({ ...record, persistence, metadata: { ...record.metadata, [IMPORT_KEY]: done } });
}
