import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { FoundRoom } from "../../shared/import/contracts.js";
import type { ImportedRooms } from "../rooms/for-import.js";
import { shortName } from "../rooms/members.js";
import type { Room } from "../rooms/store.js";
import { readMessages, type Conversation, type Message } from "./format.js";
import type { ImportHost } from "./host.js";
import type { Ledger } from "./ledger.js";
import { agentIdOf } from "./plan.js";

/** How a1pa keeps what a member said: `[Title] Chat <id> says in the room:`, then its words. */
const POST = /^\[([\s\S]{0,400}?)\] Chat ([0-9a-f]{16}) says in the room:\n\n/u;

type RoomLedger = Pick<Ledger, "room">;

async function stateOf(
  { id, pages }: Conversation,
  ledger: RoomLedger,
  rooms: ImportedRooms,
): Promise<FoundRoom["state"]> {
  const known = ledger.room(id);
  const end = await rooms.sizeOf(agentIdOf(id));
  // A stop can have come before the room was there.
  if (!known || (end === null && !known.whole)) return "new";
  if (end === null) return "removed";
  // Or before what a1pa added to it was.
  if (end !== known.size) return end === known.before ? "grown" : "continued";
  return known.pages === pages ? "here" : "grown";
}

export function describeRooms(
  found: readonly Conversation[],
  ledger: RoomLedger,
  rooms: ImportedRooms,
): Promise<FoundRoom[]> {
  return Promise.all(
    found.map(async (room) => ({
      id: room.id,
      title: room.title,
      messages: room.pages ?? 0,
      state: await stateOf(room, ledger, rooms),
    })),
  );
}

interface Written {
  size: number;
  lastPostAt: number | null;
  authors: Set<string>;
  read: Room["read"];
}

/** Writes the room's log as ours, a message at a time, and where each member had read up to. */
async function writeLog(source: string, target: string, room: Conversation): Promise<Written> {
  const marks = Object.entries(room.room?.read ?? {}).sort(([, a], [, b]) => a - b);
  const written: Written = { size: 0, lastPostAt: null, authors: new Set(), read: {} };
  const passMarks = (upTo: number) => {
    while (marks[0] && marks[0][1] <= upTo)
      written.read[agentIdOf(marks.shift()![0])] = written.size;
  };
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const file = createWriteStream(target, { mode: 0o600 });
  try {
    for await (const message of readMessages(source)) {
      if ("lost" in message) continue;
      passMarks(message.i);
      const post = readPost(message);
      if (!post) continue;
      const { author } = post;
      if (author.kind === "agent") written.authors.add(author.agentId);
      const line = Buffer.from(`${JSON.stringify(post)}\n`);
      written.size += line.length;
      written.lastPostAt = message.at;
      if (!file.write(line)) await once(file, "drain");
    }
    passMarks(Infinity);
  } finally {
    file.end();
    await once(file, "close");
  }
  return written;
}

function readPost({ kind, at: time, text }: Message) {
  if (kind === "user") return { time, author: { kind: "user" }, text } as const;
  const [head, title, id] = (kind === "work" && POST.exec(text)) || [];
  if (!head || !id) return null;
  const author = { kind: "agent", agentId: agentIdOf(id), name: shortName(title ?? null) } as const;
  return { time, author, text: text.slice(head.length) };
}

/** The import's members of a room: those the user put there, and those that spoke or read there. */
async function membersOf(
  { room }: Conversation,
  { authors, read }: Written,
  host: Pick<ImportHost, "record">,
): Promise<string[]> {
  const out = new Set((room?.without ?? []).map(agentIdOf));
  const ids = new Set([...(room?.with ?? []).map(agentIdOf), ...authors, ...Object.keys(read)]);
  const members: string[] = [];
  for (const id of ids) {
    if (out.has(id)) continue;
    const record = await host.record(id);
    // Archiving takes a chat out of its room.
    if (record && !record.archivedAt) members.push(id);
  }
  return members;
}

interface Context {
  ledger: Ledger;
  host: Pick<ImportHost, "record">;
  rooms: ImportedRooms;
  /** Its members and what each had read are taken as they stand now, with no new word too. */
  isFinal: boolean;
  /** Where the room's file is made. */
  draft: string;
  /** The key of the project a folder of a1pa's is here, as rooms know it. */
  projectKeyOf(folder: string): Promise<string | null>;
}

/** Brings a room, or what was said there since. One gone on with here, or deleted, stays so. */
export async function importRoom(
  found: Conversation,
  source: string,
  { ledger, host, rooms, draft, projectKeyOf, isFinal }: Context,
): Promise<void> {
  const state = await stateOf(found, ledger, rooms);
  if (state !== "new" && state !== "grown" && !(isFinal && state === "here")) return;
  const id = agentIdOf(found.id);
  const written = await writeLog(source, draft, found);
  const members = await membersOf(found, written, host);
  const [folder] = found.room?.projects ?? [];
  const before = (await rooms.sizeOf(id)) ?? 0;
  const known = {
    t: "room",
    id: found.id,
    pages: found.pages ?? 0,
    size: written.size,
    before,
  } as const;
  await ledger.add({ ...known, whole: false });
  const brought = await rooms.bring(
    {
      id,
      name: found.title,
      createdAt: found.created,
      lastPostAt: written.lastPostAt,
      projectKey: folder ? await projectKeyOf(folder) : null,
      added: members,
      removed: [],
      disconnected: (found.room?.off ?? [])
        .map(agentIdOf)
        .filter((member) => members.includes(member)),
      read: Object.fromEntries(
        Object.entries(written.read).filter(([one]) => members.includes(one)),
      ),
    },
    { file: draft, size: written.size, before },
    isFinal,
  );
  if (brought) await ledger.add({ ...known, whole: true });
}

/** Takes back the rooms where nothing was said since. Answers those that went. */
export async function removeRooms(ledger: Ledger, rooms: ImportedRooms): Promise<string[]> {
  const gone: string[] = [];
  for (const [id, known] of ledger.rooms) {
    if (await rooms.takeBack(agentIdOf(id), [known.size, known.before])) gone.push(id);
  }
  return gone;
}
