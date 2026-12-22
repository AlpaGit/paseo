import type { Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { glob, type Matcher } from "./glob.js";

/** What to look for in a project, by name; each is answered by the first file that matches. */
export type Probes = ReadonlyMap<string, Matcher>;
export type Found = ReadonlyMap<string, string>;

const WEB = /\.(?:html|css|scss|sass|less|tsx|jsx|vue|svelte|astro)$/i;
const CODE = /\.(?:rs|tsx?|jsx?|py|go|java|kt|swift|c|cc|cpp|h|hpp|cs|rb|php|scala|dart|ex|zig)$/i;

export const RUST = "rust";
export const WEB_WORK = "web";
export const ANY_CODE = "code";
export const INSTRUCTIONS = "instructions";

export const PROJECT_PROBES: Probes = new Map<string, Matcher>([
  [RUST, (file) => file.endsWith(".rs") || path.posix.basename(file) === "Cargo.toml"],
  [WEB_WORK, (file) => WEB.test(file) || path.posix.basename(file) === "package.json"],
  [ANY_CODE, (file) => CODE.test(file)],
  [INSTRUCTIONS, (file) => file === "AGENTS.md" || file === "CLAUDE.md"],
]);

/** Build output and dependencies, not the project's own work. */
const SKIPPED = new Set(["node_modules", "target", "dist", "build", "vendor", "out", "obj"]);
const DEPTH = 4;
const ENTRIES = 5_000;
/** A session waits for this: a slow disk answers with what it gave by then. */
const TIME_MS = 1_500;

interface Look {
  found: Map<string, string>;
  /** False when a limit cut the walk, so what is missing may still be there. */
  whole: boolean;
}

/**
 * The first levels of a folder, level by level, without what its `.gitignore` files leave out.
 * It stops as soon as every probe has its answer, which most projects give in a folder or two.
 */
export async function lookAt(folder: string, probes: Probes, now = Date.now): Promise<Look> {
  const found = new Map<string, string>();
  const pending = new Map(probes);
  const ignores: IgnoreFile[] = [];
  const queue = [{ at: "", depth: 1 }];
  const deadline = now() + TIME_MS;
  let seen = 0;
  for (const { at, depth } of queue) {
    if (pending.size === 0) return { found, whole: true };
    if (seen > ENTRIES || now() > deadline) return { found, whole: false };
    const entries = await readFolder(path.join(folder, at));
    seen += entries.length;
    if (entries.some(({ name }) => name === ".gitignore"))
      ignores.push({ at, rules: await readIgnore(path.join(folder, at, ".gitignore")) });
    for (const entry of entries) {
      const { name } = entry;
      if (name.startsWith(".")) continue;
      const file = at ? `${at}/${name}` : name;
      if (entry.isDirectory()) {
        if (depth < DEPTH && !SKIPPED.has(name) && !isIgnored(ignores, file, true))
          queue.push({ at: file, depth: depth + 1 });
        continue;
      }
      for (const [key, matches] of pending) {
        if (!matches(file)) continue;
        if (isIgnored(ignores, file, false)) break;
        found.set(key, file);
        pending.delete(key);
      }
    }
  }
  return { found, whole: true };
}

/** A folder that cannot be read holds nothing for us. */
async function readFolder(folder: string): Promise<Dirent[]> {
  try {
    return await readdir(folder, { withFileTypes: true });
  } catch {
    return [];
  }
}

interface IgnoreFile {
  /** Its folder, from the project's. */
  at: string;
  rules: { matches: Matcher; keeps: boolean; foldersOnly: boolean }[];
}

async function readIgnore(file: string): Promise<IgnoreFile["rules"]> {
  const text = await readFile(file, "utf8").catch(() => "");
  return text.split(/\r?\n/).flatMap((line) => {
    const rule = line.trimEnd();
    if (!rule || rule.startsWith("#")) return [];
    const keeps = rule.startsWith("!");
    const pattern = rule.replace(/^[!\\]/, "");
    const foldersOnly = pattern.endsWith("/");
    return [{ matches: glob(pattern.replace(/\/$/, "")), keeps, foldersOnly }];
  });
}

/** As in git, the last rule that matches decides. */
function isIgnored(ignores: readonly IgnoreFile[], file: string, folder: boolean): boolean {
  let ignored = false;
  for (const { at, rules } of ignores) {
    if (at && !file.startsWith(`${at}/`)) continue;
    const relative = at ? file.slice(at.length + 1) : file;
    for (const { matches, keeps, foldersOnly } of rules)
      if ((folder || !foldersOnly) && matches(relative)) ignored = !keeps;
  }
  return ignored;
}

const FRESH_MS = 120_000;
const KEPT = 50;

/** What each project holds, kept two minutes: agents often start several at once in one folder. */
export class ProjectLooks {
  private readonly looks = new Map<string, { at: number; look: Promise<Look> }>();

  constructor(private readonly now: () => number = Date.now) {}

  async at(folder: string, probes: Probes): Promise<Found> {
    const key = [folder, ...probes.keys()].join("\n");
    const known = this.looks.get(key);
    if (known && this.now() - known.at < FRESH_MS) return (await known.look).found;
    const look = this.lookAgain(folder, probes, known?.look);
    this.looks.delete(key);
    this.looks.set(key, { at: this.now(), look });
    if (this.looks.size > KEPT) this.looks.delete(this.looks.keys().next().value!);
    return (await look).found;
  }

  /** A walk cut short takes nothing away from what an earlier one saw. */
  private async lookAgain(folder: string, probes: Probes, before?: Promise<Look>): Promise<Look> {
    const look = await lookAt(folder, probes, this.now);
    if (look.whole || !before) return look;
    return { found: new Map([...(await before).found, ...look.found]), whole: false };
  }
}
