import { randomUUID } from "node:crypto";
import { link, rm, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { replaceFile } from "../write-file.js";

/**
 * One login file under two names, for a CLI that keeps it in the folder of its sessions: neither
 * the folder nor a link to it can be shared, the file can. A hard link needs no privilege, only the
 * same disk, and the file is never read here.
 *
 * A CLI that writes its file anew rather than in place leaves the two names on two files. The
 * latest then replaces the other, before each launch.
 */
export async function joinLogins(mine: string, theirs: string): Promise<boolean> {
  const [own, other] = await Promise.all([look(mine), look(theirs)]);
  if (!other) return own !== null;
  if (own && idOf(own) === idOf(other)) return true;
  await (own && own.mtimeNs > other.mtimeNs ? replace(theirs, mine) : replace(mine, theirs));
  return true;
}

/** The file both names are on, to know it by later. Null while they are on two, or one is missing. */
export async function sharedFile(mine: string, theirs: string): Promise<string | null> {
  const [own, other] = await Promise.all([look(mine), look(theirs)]);
  return own && other && idOf(own) === idOf(other) ? idOf(own) : null;
}

/**
 * Signed out in the other app: its name of the file they shared is gone while its folder is there,
 * and ours is the last. Ours goes too, so that one login is never signed in here alone. A file that
 * was never `shared` is a sign-in it was not given yet.
 */
export async function followSignOut(
  mine: string,
  theirs: string,
  shared: string | undefined,
): Promise<boolean> {
  const [own, other, folder] = await Promise.all([
    look(mine),
    look(theirs),
    look(path.dirname(theirs)),
  ]);
  if (!own || other || !folder || own.nlink > 1n || idOf(own) !== shared) return false;
  await unlink(mine);
  return true;
}

/** After a sign-in here: the other app has it too, unless its folder is gone. */
export async function shareLogin(mine: string, theirs: string): Promise<void> {
  if ((await look(mine)) && (await look(path.dirname(theirs)))) await replace(theirs, mine);
}

/** Whether two folders are on one disk, where a file can have a name in each. */
export async function onSameDisk(one: string, two: string): Promise<boolean> {
  const [first, second] = await Promise.all([nearest(one), nearest(two)]);
  return first !== null && first.dev === second?.dev;
}

async function replace(file: string, by: string): Promise<void> {
  const draft = `${file}.${randomUUID()}.link`;
  await link(by, draft);
  try {
    await replaceFile(draft, file);
  } finally {
    // Also once it worked: over the same file under another name, a rename leaves the draft.
    await rm(draft, { force: true }).catch(() => undefined);
  }
}

function idOf({ dev, ino }: { dev: bigint; ino: bigint }): string {
  return `${dev}:${ino}`;
}

function look(file: string) {
  return stat(file, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  });
}

async function nearest(folder: string) {
  for (let at = path.resolve(folder); ; at = path.dirname(at)) {
    const found = await look(at);
    if (found || at === path.dirname(at)) return found;
  }
}
