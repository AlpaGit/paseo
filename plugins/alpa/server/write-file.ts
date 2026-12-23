import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";

/** On Windows, whoever reads a file (an antivirus, an indexer) keeps it from being replaced. */
const HELD = new Set(["EPERM", "EACCES", "EBUSY"]);
/** Between tries, in ms: half a second in all, as those let go within a few. */
const PAUSES = [10, 20, 40, 80, 150, 200];

/** Replaces the whole file or leaves it as it was, whatever stops the daemon meanwhile. */
export async function writeWhole(file: string, text: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  // Its own name: a store of before a reload may still be writing.
  const draft = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(draft, text, { mode: 0o600 });
    await replace(draft, file);
  } catch (error) {
    await rm(draft, { force: true });
    throw error;
  }
}

async function replace(draft: string, file: string): Promise<void> {
  for (const wait of PAUSES) {
    try {
      return await rename(draft, file);
    } catch (error) {
      if (!HELD.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
      await pause(wait);
    }
  }
  await rename(draft, file);
}
