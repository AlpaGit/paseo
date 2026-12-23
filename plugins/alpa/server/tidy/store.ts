import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const sessionSchema = z.object({ provider: z.string(), id: z.string(), tries: z.number() });
export type SessionToDelete = z.infer<typeof sessionSchema>;

const spaceSchema = z.object({ chats: z.number(), bytes: z.number() });

/** By agent, never in its metadata: a fork or a subagent copies those. */
const fileSchema = z.object({
  version: z.literal(1),
  /** Put away on its own, with the turn it had ended by then. */
  archived: z.record(z.string(), z.object({ turn: z.string().nullable() })).default({}),
  /** Brought back by the user after that turn: it stays until it has another. */
  kept: z.record(z.string(), z.object({ turn: z.string().nullable() })).default({}),
  /** Opened on a session Paseo did not make, and when: that session is not ours to delete. */
  foreign: z.record(z.string(), z.number()).default({}),
  /** Of conversations deleted already. Written first, so that a stop leaves none behind. */
  sessions: z.array(sessionSchema).default([]),
  last: spaceSchema.extend({ at: z.number() }).nullable().default(null),
  total: spaceSchema.default({ chats: 0, bytes: 0 }),
});
export type TidyState = z.infer<typeof fileSchema>;

export class TidyStore {
  private loading: Promise<TidyState> | null = null;
  private writing: Promise<void> = Promise.resolve();
  private readonly file: string;

  constructor(home: string) {
    this.file = path.join(home, "alpa", "tidy.json");
  }

  read(): Promise<TidyState> {
    this.loading ??= this.load();
    return this.loading;
  }

  /** Changes what is in memory, and answers once it is on the disk. */
  async change(edit: (state: TidyState) => void): Promise<void> {
    const state = await this.read();
    edit(state);
    const text = JSON.stringify(state);
    const write = this.writing.then(() => this.write(text));
    this.writing = write.catch(() => undefined);
    await write;
  }

  private async load(): Promise<TidyState> {
    try {
      return fileSchema.parse(JSON.parse(await readFile(this.file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return fileSchema.parse({ version: 1 });
    }
  }

  private async write(text: string): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${process.pid}.tmp`;
    await writeFile(temporary, text, { mode: 0o600 });
    await rename(temporary, this.file);
  }
}
