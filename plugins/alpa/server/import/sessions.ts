import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { cp, mkdir, open, readdir, realpath, rm, stat, type FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { NativeSession } from "../../shared/import/contracts.js";
import { googleSessionFolder } from "../accounts/gemini-home.js";
import type { Header } from "./format.js";
import type { SessionHandle } from "./host.js";
import type { Need } from "./room.js";
import { replaceFile } from "../write-file.js";

const UUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl(?:\.zst)?$/u;

/** The folders where Paseo's own CLIs keep their sessions. */
export interface CliHomes {
  claude: string;
  codex: string;
  /** agy's data folder. */
  antigravity: string;
}

export function cliHomes(env: NodeJS.ProcessEnv): CliHomes {
  // `ALPA_CLI_HOME`: the user's home, for a daemon that runs on a throwaway one.
  const home = env.ALPA_CLI_HOME || env.HOME || env.USERPROFILE || homedir();
  return {
    claude: env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"),
    codex: env.CODEX_HOME || path.join(home, ".codex"),
    antigravity: googleSessionFolder(env),
  };
}

async function list(directory: string): Promise<string[]> {
  try {
    return await readdir(directory);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw error;
  }
}

async function claudeSessions(home: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const projects = path.join(home, "projects");
  for (const project of await list(projects)) {
    for (const file of await list(path.join(projects, project))) {
      const id = UUID.exec(file)?.[1];
      if (id) found.set(id, path.join(projects, project, file));
    }
  }
  return found;
}

async function codexSessions(home: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  async function walk(directory: string, depth: number): Promise<void> {
    for (const name of await list(directory)) {
      const id = UUID.exec(name)?.[1];
      if (id) found.set(id, path.join(directory, name));
      // sessions/<year>/<month>/<day>/
      else if (depth < 3) await walk(path.join(directory, name), depth + 1);
    }
  }
  await walk(path.join(home, "sessions"), 0);
  await walk(path.join(home, "archived_sessions"), 0);
  return found;
}

function agyDatabase(dataDir: string, id: string): string {
  return path.join(dataDir, "conversations", `${id}.db`);
}

async function exists(file: string): Promise<boolean> {
  return stat(file).then(
    () => true,
    () => false,
  );
}

/** The files of the sessions of Paseo's own CLIs, by id, listed once for a whole import. */
export interface SessionIndex {
  claude: ReadonlyMap<string, string>;
  codex: ReadonlyMap<string, string>;
}

export async function indexSessions(homes: CliHomes): Promise<SessionIndex> {
  const [claude, codex] = await Promise.all([
    claudeSessions(homes.claude),
    codexSessions(homes.codex),
  ]);
  return { claude, codex };
}

/**
 * The sessions of a1pa's chats that can still be copied, by chat. Claude Code's and Codex's are
 * looked for where Paseo's own CLIs read them: a1pa links its accounts' folders there.
 */
export async function findSessions(
  header: Header,
  { claude, codex }: SessionIndex,
  homes: CliHomes,
): Promise<Map<string, NativeSession>> {
  const accounts = new Map(header.connectors.map((connector) => [connector.id, connector]));
  const found = new Map<string, NativeSession>();
  for (const { id: chat, session } of header.conversations) {
    if (!session || session.to_copy) continue;
    const { id } = session;
    const account = accounts.get(session.connector);
    // By where it is, not by its account: one removed from a1pa leaves its sessions there.
    if (claude.has(id)) found.set(chat, { cli: "claude", id, home: homes.claude });
    else if (codex.has(id)) found.set(chat, { cli: "codex", id, home: homes.codex });
    else if (account?.kind === "google-account" && account.home) {
      const home = path.join(account.home, "antigravity-cli");
      if (await exists(agyDatabase(home, id))) found.set(chat, { cli: "antigravity", id, home });
    }
  }
  return found;
}

async function sizeOf(file: string): Promise<number> {
  try {
    return (await stat(file)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}

async function folderSize(folder: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
    const inside = path.join(folder, entry.name);
    total += entry.isDirectory() ? await folderSize(inside) : await sizeOf(inside);
  }
  return total;
}

/** Codex packs the sessions it put away: a copy is written unpacked. */
const PACKED = 10;

/** What the copy of a session takes, where its CLI keeps them. */
export async function sessionNeed(
  { cli, id, home }: NativeSession,
  homes: CliHomes,
  index?: SessionIndex,
): Promise<Need> {
  if (cli === "antigravity") {
    const database = agyDatabase(home, id);
    const sizes = await Promise.all([
      sizeOf(database),
      sizeOf(`${database}-wal`),
      folderSize(path.join(home, "brain", id)),
    ]);
    return { folder: homes.antigravity, bytes: sizes.reduce((sum, size) => sum + size, 0) };
  }
  const file = (index ?? (await indexSessions(homes)))[cli].get(id);
  const bytes = file ? await sizeOf(file) : 0;
  return { folder: homes[cli], bytes: file?.endsWith(".zst") ? bytes * PACKED : bytes };
}

interface Sqlite {
  DatabaseSync: new (file: string) => {
    prepare(sql: string): { get(): Record<string, unknown> | undefined };
    exec(sql: string): void;
    close(): void;
  };
}

/** The header of SQLite's write-ahead log, whose salts change each time it starts over. */
const LOG_HEADER_BYTES = 32;

/** Null when it is not there, or is empty: the database file then holds everything. */
async function readLogHeader(database: string): Promise<string | null> {
  let log: FileHandle;
  try {
    log = await open(`${database}-wal`, "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    const { bytesRead, buffer } = await log.read(Buffer.alloc(LOG_HEADER_BYTES), 0);
    return bytesRead === LOG_HEADER_BYTES ? buffer.toString("hex") : null;
  } finally {
    await log.close();
  }
}

/** Through streams: on Windows, `copyFile` would keep SQLite from its own file meanwhile. */
function copyBytes(from: string, to: string): Promise<void> {
  return pipeline(createReadStream(from), createWriteStream(to));
}

async function sameBytes(one: string, other: string): Promise<boolean> {
  const hash = async (file: string) => {
    const sum = createHash("sha256");
    for await (const chunk of createReadStream(file)) sum.update(chunk as Buffer);
    return sum.digest("hex");
  };
  const [a, b] = await Promise.all([hash(one), hash(other)]);
  return a === b;
}

/**
 * Copies a database another process may be writing to, and says whether the copy is one state of
 * it. SQLite's own backup would open the original, which can leave a `-shm` beside it.
 *
 * With a log: the file first, then its log. What a checkpoint moved into the file while it was
 * read is still in the log, which is replayed over the copy, and a last write half read there is
 * dropped by its checksum. That fails only if the log started over in between, and its header says
 * so. With none, nothing but the file changes, and it is read twice.
 */
async function copyDatabase(source: string, draft: string): Promise<boolean> {
  if (await exists(`${source}-journal`)) return false;
  const log = await readLogHeader(source);
  await copyBytes(source, draft);
  if (log !== null) {
    try {
      await copyBytes(`${source}-wal`, `${draft}-wal`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  } else {
    // A log seen here may be going into the file under both readings.
    if ((await readLogHeader(source)) !== null) return false;
    if (!(await sameBytes(source, draft))) return false;
  }
  if ((await readLogHeader(source)) !== log || (await exists(`${source}-journal`))) return false;
  return settle(draft);
}

/** Folds the copied log into the copied database, and checks it. */
function settle(database: string): boolean {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as unknown as Sqlite;
  const db = new DatabaseSync(database);
  try {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    return Object.values(db.prepare("PRAGMA quick_check").get() ?? {})[0] === "ok";
  } catch {
    return false;
  } finally {
    db.close();
  }
}

const COPY_TRIES = 8;
const COPY_WAIT_MS = 250;

/** What Paseo keeps of an agy session. */
export function agyHandle(id: string): SessionHandle & { metadata: Record<string, unknown> } {
  const persistence = { version: 1, data: { sessionId: id } };
  return {
    provider: "antigravity",
    sessionId: `plugin:${JSON.stringify(persistence)}`,
    metadata: { pluginProviderPersistence: persistence },
  };
}

/**
 * Copies an agy session from a1pa's folder to the one Paseo's agy reads, under the same id, which
 * its database repeats on every step: the two folders never meet. a1pa's is only read.
 */
export async function copyAgySession(
  session: Pick<NativeSession, "id" | "home">,
  target: string,
  waitMs = COPY_WAIT_MS,
): Promise<SessionHandle | null> {
  const { id } = session;
  const source = agyDatabase(session.home, id);
  if (!(await exists(source))) return null;
  const copy = agyDatabase(target, id);
  await mkdir(path.dirname(copy), { recursive: true });
  const [from, to] = await Promise.all([
    realpath(path.dirname(source)),
    realpath(path.dirname(copy)),
  ]);
  if (from === to) throw new Error("Paseo's Antigravity uses a1pa's own folder");

  const draft = `${copy}.import`;
  const brain = path.join(target, "brain", id);
  const brainDraft = `${brain}.import`;
  const drop = async () => {
    await Promise.all(["", "-wal", "-shm"].map((end) => rm(draft + end, { force: true })));
    await rm(brainDraft, { recursive: true, force: true });
  };
  try {
    for (let tries = 1; ; tries += 1) {
      await drop();
      if (await copyDatabase(source, draft)) break;
      if (tries === COPY_TRIES) throw new Error("a1pa is writing to this session");
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    const artifacts = path.join(session.home, "brain", id);
    if (await exists(artifacts)) {
      // Copied, not linked: nothing shows that agy never writes again in a file of its own.
      await cp(artifacts, brainDraft, { recursive: true });
      // Without its database beside it, what is there is left from a copy that was cut.
      await rm(brain, { recursive: true, force: true });
      await replaceFile(brainDraft, brain);
    }
    // Last: a session is there once its database is.
    await replaceFile(draft, copy);
  } finally {
    await drop();
  }
  return agyHandle(id);
}
