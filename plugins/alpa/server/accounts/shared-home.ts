import { copyFile, lstat, mkdir, readdir, rm, stat, symlink, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

/**
 * What an account with a folder of its own takes from the user's: every CLI but Claude Code needs
 * one, since nothing narrower than its whole folder holds the login.
 */
export interface SharedSetup {
  /** Session stores, linked whole: a chat finds its session from any account. */
  stores: readonly string[];
  /** Configuration files, copied when the user's is newer. */
  files: readonly string[];
  /** Folders whose entries are linked or copied one by one. */
  folders: readonly string[];
  /** The login, the account's own. */
  logins: readonly string[];
}

/** The user's home as the environment gives it, so a test or a demo never reaches the real one. */
export function userHome(env: NodeJS.ProcessEnv): string {
  return (process.platform === "win32" ? env.USERPROFILE : env.HOME) || homedir();
}

async function kindOf(file: string): Promise<"none" | "link" | "directory" | "file"> {
  try {
    const found = await lstat(file);
    if (found.isSymbolicLink()) return "link";
    return found.isDirectory() ? "directory" : "file";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "none";
    throw error;
  }
}

/** A junction on Windows, which needs no privilege; a symbolic link elsewhere. */
function linkDirectory(target: string, link: string): Promise<void> {
  return symlink(target, link, process.platform === "win32" ? "junction" : "dir");
}

async function linkStore(source: string, home: string, name: string): Promise<void> {
  const link = path.join(home, name);
  const existing = await kindOf(link);
  if (existing === "link") return;
  if (existing === "directory") {
    // A store the account already wrote to stays its own: nothing is lost.
    if ((await readdir(link)).length > 0) return;
    await rm(link, { recursive: true });
  }
  await mkdir(path.join(source, name), { recursive: true });
  await mkdir(path.dirname(link), { recursive: true });
  await linkDirectory(path.join(source, name), link);
}

/** The newer file wins: the CLI may have rewritten its copy. */
async function copyNewer(from: string, to: string): Promise<void> {
  const source = await stat(from).catch(() => null);
  if (!source?.isFile()) return;
  const copy = await stat(to).catch(() => null);
  if (copy && source.mtimeMs <= copy.mtimeMs) return;
  await mkdir(path.dirname(to), { recursive: true });
  await copyFile(from, to);
}

async function shareEntries(source: string, home: string, name: string): Promise<void> {
  const [from, to] = [path.join(source, name), path.join(home, name)];
  const entries = await readdir(from, { withFileTypes: true }).catch(() => []);
  const own = await readdir(to).catch(() => []);
  if (entries.length === 0 && own.length === 0) return;
  await mkdir(to, { recursive: true });
  for (const entry of own) {
    const file = path.join(to, entry);
    // What the user removed from their folder leaves a dead link here.
    if ((await kindOf(file)) === "link" && !(await stat(file).catch(() => null)))
      await unlink(file);
  }
  for (const entry of entries) {
    // A CLI keeps what it generates itself in hidden entries (Codex's `skills/.system`).
    if (entry.name.startsWith(".")) continue;
    const [target, file] = [path.join(from, entry.name), path.join(to, entry.name)];
    if ((await stat(target).catch(() => null))?.isDirectory()) {
      if ((await kindOf(file)) === "none") await linkDirectory(target, file);
    } else {
      await copyNewer(target, file);
    }
  }
}

const preparing = new Map<string, Promise<void>>();

/** Two chats that open together on one account share the work: each would make the same links. */
export function prepareHome(setup: SharedSetup, source: string, home: string): Promise<void> {
  const running = preparing.get(home);
  if (running) return running;
  const run = prepare(setup, source, home).finally(() => preparing.delete(home));
  preparing.set(home, run);
  return run;
}

async function prepare(setup: SharedSetup, source: string, home: string): Promise<void> {
  await mkdir(home, { recursive: true, mode: 0o700 });
  await Promise.all([
    ...setup.stores.map((name) => linkStore(source, home, name)),
    ...setup.files.map((name) => copyNewer(path.join(source, name), path.join(home, name))),
    ...setup.folders.map((name) => shareEntries(source, home, name)),
  ]);
}

/** False when a folder on the way is a link: what is under it is not the account's. */
async function isOwn(home: string, name: string): Promise<boolean> {
  const parents = path.normalize(name).split(path.sep).slice(0, -1);
  let folder = home;
  for (const parent of parents) {
    folder = path.join(folder, parent);
    if ((await kindOf(folder)) === "link") return false;
  }
  return true;
}

async function unlinkAll(folder: string): Promise<void> {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const file = path.join(folder, entry.name);
    if (entry.isSymbolicLink()) await unlink(file);
    else if (entry.isDirectory()) await unlinkAll(file);
  }
}

/**
 * Deletes a removed account's folder without following a link, wherever it is. A session store the
 * account keeps for itself is the user's history: the folder then stays, and only the login goes.
 */
export async function removeHome(setup: SharedSetup, home: string): Promise<void> {
  const kind = await kindOf(home);
  if (kind === "none") return;
  if (kind !== "directory") return unlink(home);
  let ownSessions = false;
  for (const name of setup.stores) {
    if (!(await isOwn(home, name))) continue;
    const store = path.join(home, name);
    if ((await kindOf(store)) === "directory" && (await readdir(store)).length > 0)
      ownSessions = true;
  }
  for (const name of setup.logins)
    if (await isOwn(home, name)) await rm(path.join(home, name), { force: true });
  await unlinkAll(home);
  if (!ownSessions) await rm(home, { recursive: true, force: true, maxRetries: 3 });
}
