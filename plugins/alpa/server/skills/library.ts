import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseSkill, unwrap, type SkillFile } from "./header.js";
import { shippedSkills } from "./texts/index.js";

export interface Skill {
  name: string;
  description: string;
  body: string;
  origin: "shipped" | "changed" | "own";
  /** Only the user's skills say these. */
  always: boolean;
  paths: readonly string[];
  /** The user's file; null for one of ours. */
  file: string | null;
  /** The folder of a `SKILL.md`, which may hold more files for the agent. */
  folder: string | null;
}

/** Lowercase words joined by hyphens, as the CLIs take them, and never a device of Windows. */
const NAME = /^(?!(?:con|prn|aux|nul|com\d|lpt\d)$)[a-z0-9][a-z0-9-]{0,63}$/;

export type SaveError = "name" | "taken" | "empty";

const SHIPPED: ReadonlyMap<string, Skill> = new Map(
  shippedSkills.map(({ name, description, body }) => [
    name,
    {
      name,
      description,
      body: unwrap(body),
      origin: "shipped",
      always: false,
      paths: [],
      file: null,
      folder: null,
    },
  ]),
);

/**
 * Our skills, then the user's: `<name>.md`, or `<name>/SKILL.md` with files beside it. One of
 * theirs under one of our names takes its place, and ours comes back when the file goes. Read
 * each time it is needed: a few small files, always as they are now.
 */
export class SkillLibrary {
  readonly folder: string;

  constructor(home: string) {
    this.folder = path.join(home, "alpa", "skills");
  }

  async all(): Promise<Skill[]> {
    const skills = new Map(SHIPPED);
    for (const skill of await this.own()) skills.set(skill.name, skill);
    return [...skills.values()];
  }

  async find(name: string): Promise<Skill | null> {
    return (await this.all()).find((skill) => skill.name === name) ?? null;
  }

  async source(skill: Skill): Promise<string> {
    if (skill.file) return readFile(skill.file, "utf8");
    return `---\nname: ${skill.name}\ndescription: ${skill.description}\n---\n\n${skill.body}\n`;
  }

  /** Writes the user's text over their file, or beside our skill of that name, which stays. */
  async save(name: string | null, source: string): Promise<SaveError | null> {
    const parsed = parseSkill(source);
    if (!parsed.body) return "empty";
    const target = parsed.name ?? name;
    if (!target || !NAME.test(target)) return "name";
    const skills = await this.all();
    if (target !== name && skills.some((skill) => skill.name === target)) return "taken";
    const current = skills.find((skill) => skill.name === name);
    // Ours keeps its name: under another one, this file would no longer replace it.
    if (current && current.origin !== "own" && target !== name) return "name";
    await this.write(current?.file ?? path.join(this.folder, `${target}.md`), source);
    return null;
  }

  async remove(name: string): Promise<void> {
    const skill = await this.find(name);
    if (skill?.file) await rm(skill.file, { force: true });
  }

  private async write(file: string, source: string): Promise<void> {
    await mkdir(path.dirname(file), { recursive: true });
    const draft = `${file}.${process.pid}.tmp`;
    await writeFile(draft, source, "utf8");
    await rename(draft, file);
  }

  private async own(): Promise<Skill[]> {
    const entries = await readdir(this.folder, { withFileTypes: true }).catch(() => []);
    const read = await Promise.all(
      entries.map((entry) => {
        const at = path.join(this.folder, entry.name);
        if (entry.isDirectory() || entry.isSymbolicLink())
          return readOwn(path.join(at, "SKILL.md"), entry.name, at);
        return entry.name.endsWith(".md") ? readOwn(at, entry.name.slice(0, -3), null) : null;
      }),
    );
    return read
      .filter((skill) => skill !== null)
      .sort((left, right) => (left.name < right.name ? -1 : 1));
  }
}

async function readOwn(file: string, given: string, folder: string | null): Promise<Skill | null> {
  const source = await readFile(file, "utf8").catch(() => null);
  if (source === null) return null;
  const parsed: SkillFile = parseSkill(source);
  const name = (parsed.name ?? given).toLowerCase().replace(/[\s_]+/g, "-");
  if (!NAME.test(name) || !parsed.body) {
    console.warn(`[skills] ${file} is left out: it needs a name of letters, digits and hyphens`);
    return null;
  }
  const { description, body, always, paths } = parsed;
  const origin = SHIPPED.has(name) ? "changed" : "own";
  return { name, description, body, origin, always, paths, file, folder };
}
