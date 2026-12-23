import { readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { importMetadataSchema, IMPORT_KEY } from "../../shared/import/contracts.js";
import type { CliHomes } from "../import/sessions.js";
import type { StoredAgent } from "./host.js";
import type { SessionToDelete } from "./store.js";

/** The sessions we know how to delete whole. Those of the other CLIs stay where they are. */
const PROVIDERS: ReadonlySet<string> = new Set(["claude", "codex", "antigravity"]);
/** Every id becomes a file's name: nothing else may lead out of the CLI's folder. */
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;

type Session = Pick<SessionToDelete, "provider" | "id">;

/** The CLI sessions a conversation runs, or ran, on. */
export function sessionsOf({ persistence, previousSessions = [] }: StoredAgent): SessionToDelete[] {
  const found: SessionToDelete[] = [];
  for (const handle of [persistence, ...previousSessions]) {
    if (!handle || !PROVIDERS.has(handle.provider)) continue;
    const plugin = handle.metadata?.pluginProviderPersistence as
      | { data?: { sessionId?: unknown } }
      | undefined;
    const id = plugin?.data?.sessionId ?? handle.nativeHandle ?? handle.sessionId;
    if (typeof id === "string" && UUID.test(id))
      found.push({ provider: handle.provider, id, tries: 0 });
  }
  return found;
}

const keyOf = ({ provider, id }: Session) => `${provider}:${id}`;

/**
 * The sessions that must stay: those another conversation has, and a1pa's own, where the import
 * found them.
 */
export function sessionsInUse(records: readonly StoredAgent[], homes: CliHomes): Set<string> {
  const used = new Set<string>();
  for (const record of records) {
    for (const session of sessionsOf(record)) used.add(keyOf(session));
    const imported = importMetadataSchema.safeParse(record.metadata[IMPORT_KEY]).data?.session;
    // agy's copy keeps its id, in a folder that is not a1pa's.
    if (!imported || (imported.cli === "antigravity" && imported.home !== homes.antigravity))
      continue;
    used.add(keyOf({ provider: imported.cli, id: imported.id }));
  }
  return used;
}

export function isInUse(used: ReadonlySet<string>, session: Session): boolean {
  return used.has(keyOf(session));
}

async function sizeOf(target: string): Promise<number> {
  const found = await stat(target).catch(() => null);
  if (!found?.isDirectory()) return found?.size ?? 0;
  let bytes = 0;
  for (const name of await readdir(target)) bytes += await sizeOf(path.join(target, name));
  return bytes;
}

async function remove(target: string): Promise<number> {
  const bytes = await sizeOf(target);
  await rm(target, { recursive: true, force: true, maxRetries: 3 });
  return bytes;
}

async function list(directory: string): Promise<string[]> {
  return readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
}

/** Claude Code's: a transcript, its subagents' folder, and the files it kept to rewind. */
async function deleteClaude(home: string, ids: ReadonlySet<string>): Promise<number> {
  let bytes = 0;
  const projects = path.join(home, "projects");
  // One listing for all: a chat's project folder is not always the one its folder names.
  for (const project of await list(projects)) {
    const folder = path.join(projects, project);
    for (const name of await list(folder).catch(() => [])) {
      if (ids.has(name.replace(/\.jsonl$/u, ""))) bytes += await remove(path.join(folder, name));
    }
  }
  for (const id of ids) bytes += await remove(path.join(home, "file-history", id));
  return bytes;
}

async function deleteAgy(home: string, ids: ReadonlySet<string>): Promise<number> {
  let bytes = 0;
  for (const id of ids) {
    for (const end of ["", "-wal", "-shm", "-journal"]) {
      bytes += await remove(path.join(home, "conversations", `${id}.db${end}`));
    }
    bytes += await remove(path.join(home, "brain", id));
    bytes += await remove(path.join(home, "annotations", `${id}.pbtxt`));
  }
  return bytes;
}

interface Deleted {
  bytes: number;
  /** Those that are still there. */
  left: SessionToDelete[];
}

/** Deletes sessions by provider, each CLI's own way. */
export async function deleteSessions(
  sessions: readonly SessionToDelete[],
  homes: CliHomes,
  deleteCodex: (ids: string[]) => Promise<{ sessionId: string; bytes: number }[]>,
): Promise<Deleted> {
  const deleted: Deleted = { bytes: 0, left: [] };
  const ways = {
    claude: async (ids: ReadonlySet<string>) => ({
      bytes: await deleteClaude(homes.claude, ids),
      gone: ids,
    }),
    antigravity: async (ids: ReadonlySet<string>) => ({
      bytes: await deleteAgy(homes.antigravity, ids),
      gone: ids,
    }),
    codex: async (ids: ReadonlySet<string>) => {
      const gone = await deleteCodex([...ids]);
      return {
        bytes: gone.reduce((sum, { bytes }) => sum + bytes, 0),
        gone: new Set(gone.map(({ sessionId }) => sessionId)),
      };
    },
  };
  for (const provider of ["claude", "antigravity", "codex"] as const) {
    const own = sessions.filter((session) => session.provider === provider);
    if (own.length === 0) continue;
    try {
      const { bytes, gone } = await ways[provider](new Set(own.map(({ id }) => id)));
      deleted.bytes += bytes;
      deleted.left.push(...own.filter(({ id }) => !gone.has(id)));
    } catch (error) {
      console.warn(`[tidy] ${provider}'s sessions could not be deleted`, error);
      deleted.left.push(...own);
    }
  }
  return deleted;
}
