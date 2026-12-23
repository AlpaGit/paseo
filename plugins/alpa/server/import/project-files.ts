import { createHash } from "node:crypto";
import { lstat, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FoundFile } from "../../shared/import/contracts.js";
import type { Header } from "./format.js";
import type { Ledger } from "./ledger.js";
import { convertProjectFile, type ProjectFile } from "./project-file.js";

const SOURCE = path.join(".a1pa", "worktree.toml");
const TARGET = "paseo.json";
/** Far more than anyone writes by hand. */
const MAX_BYTES = 256 * 1024;

function hashOf(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function readSource(folder: string): Promise<string | null> {
  const file = path.join(folder, SOURCE);
  const found = await lstat(file).catch(() => null);
  if (!found?.isFile() || found.size > MAX_BYTES) return null;
  return readFile(file, "utf8");
}

/** The projects a1pa knows, by folder. */
function projectsOf({ projects, conversations }: Header): Map<string, string> {
  const names = new Map(projects.map(({ folder, name }) => [folder, name]));
  for (const { project } of conversations) {
    if (project && !names.has(project)) names.set(project, path.basename(project));
  }
  return names;
}

async function stateOf(
  folder: string,
  { text }: ProjectFile,
  ledger: Pick<Ledger, "files">,
): Promise<FoundFile["state"]> {
  const target = path.join(folder, TARGET);
  const written = ledger.files.get(folder);
  // Whatever it is, a link that leads nowhere included, it is not ours to replace.
  if (!(await lstat(target).catch(() => null))) {
    if (written) return "removed";
    return text === null ? "nothing" : "new";
  }
  if (!written) return "own";
  return hashOf(await readFile(target).catch(() => "")) === written ? "here" : "changed";
}

/** What each project declares to a1pa, and what would be written for Paseo. Nothing is written. */
export async function findProjectFiles(
  header: Header,
  ledger: Pick<Ledger, "files">,
  platform: NodeJS.Platform = process.platform,
): Promise<FoundFile[]> {
  const found: FoundFile[] = [];
  for (const [folder, name] of projectsOf(header)) {
    const source = await readSource(folder);
    if (source === null) continue;
    try {
      const file = convertProjectFile(source, platform);
      const { entries, missing } = file;
      found.push({ folder, name, state: await stateOf(folder, file, ledger), entries, missing });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const missing = [{ kind: "unreadable" as const, detail }];
      found.push({ folder, name, state: "nothing", entries: [], missing });
    }
  }
  return found;
}

/** Writes the `paseo.json` of the projects asked for that have none. */
export async function writeProjectFiles(
  folders: readonly string[],
  ledger: Ledger,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  for (const folder of folders) {
    try {
      const source = await readSource(folder);
      const text = source === null ? null : convertProjectFile(source, platform).text;
      const target = path.join(folder, TARGET);
      if (text === null || (await lstat(target).catch(() => null))) continue;
      // Before the file: a stop in between leaves nothing that is not known.
      await ledger.add({ t: "file", folder, hash: hashOf(text) });
      // Made by someone meanwhile, it is theirs.
      await writeFile(target, text, { flag: "wx" });
    } catch (error) {
      // One folder that cannot be written keeps nothing else from coming.
      console.warn(`[import] ${folder} did not get its paseo.json`, error);
    }
  }
}

/** Takes back the files that are still as they were written. Answers the folders let go of. */
export async function removeProjectFiles(ledger: Pick<Ledger, "files">): Promise<string[]> {
  for (const [folder, hash] of ledger.files) {
    const target = path.join(folder, TARGET);
    const bytes = await readFile(target).catch(() => null);
    if (bytes && hashOf(bytes) === hash) await rm(target);
  }
  return [...ledger.files.keys()];
}
