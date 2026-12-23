import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { resolveHome } from "../accounts/store.js";
import { imageFormat } from "./format.js";

const fileSchema = z.object({
  version: z.literal(1),
  /** The images each chat shows, by agent ID. */
  chats: z.record(z.string(), z.array(z.string())),
});
type StoreFile = z.infer<typeof fileSchema>;

/**
 * The images of the chats, each kept once, named by its content. They are among Paseo's
 * attachments, the place it lets every paired device read; the list of who shows what is with the
 * rest of our state. An image goes with the last chat that shows it.
 */
export class ImageStore {
  readonly folder: string;
  private readonly file: string;
  private data: Promise<StoreFile> | null = null;
  private working: Promise<unknown> = Promise.resolve();

  constructor(home: string) {
    this.folder = path.join(home, "paseo-attachments", "alpa");
    this.file = path.join(home, "alpa", "images.json");
  }

  /**
   * Keeps an image for a chat, and for `others` that may name it too. Answers where; null when the
   * bytes are not an image.
   */
  keep(agentId: string, bytes: Uint8Array, others: readonly string[] = []): Promise<string | null> {
    const name = nameOf(bytes);
    if (!name) return Promise.resolve(null);
    return this.alone(async () => {
      // Listed first: a stop in between leaves a name without a file, never a file without a name.
      await this.list([agentId, ...others], [name]);
      const file = path.join(this.folder, name);
      if (!(await sizeOf(file))) await writeWhole(file, bytes);
      return file;
    });
  }

  /** Whether a chat has this very image already. */
  shows(agentId: string, bytes: Uint8Array): Promise<boolean> {
    const name = nameOf(bytes);
    return this.alone(async () => {
      const { chats } = await this.load();
      return name !== null && (chats[agentId]?.includes(name) ?? false);
    });
  }

  /** Keeps what a chat shows for another one too. */
  share(from: string, to: string): Promise<void> {
    return this.alone(async () => this.list([to], (await this.load()).chats[from] ?? []));
  }

  /** Lets go of a deleted chat's images. Answers the bytes given back. */
  forget(agentId: string): Promise<number> {
    return this.alone(async () => {
      const { chats } = await this.load();
      const shown = chats[agentId];
      if (!shown) return 0;
      delete chats[agentId];
      const others = new Set(Object.values(chats).flat());
      const freed = await Promise.all(
        shown
          .filter((name) => !others.has(name))
          .map((name) => remove(path.join(this.folder, name))),
      );
      await this.save();
      return freed.reduce((sum, bytes) => sum + bytes, 0);
    });
  }

  /** Forgets the chats that are gone, and what a stop in the middle of a write left. */
  async sweep(exists: (agentId: string) => Promise<boolean>): Promise<void> {
    for (const agentId of Object.keys((await this.load()).chats))
      if (!(await exists(agentId))) await this.forget(agentId);
    await this.alone(async () => {
      const names = new Set(Object.values((await this.load()).chats).flat());
      const files = await readdir(this.folder).catch(() => []);
      await Promise.all(
        files
          .filter((name) => !names.has(name))
          .map((name) => remove(path.join(this.folder, name))),
      );
    });
  }

  private async list(agentIds: readonly string[], names: readonly string[]): Promise<void> {
    const { chats } = await this.load();
    let changed = false;
    for (const agentId of agentIds) {
      const shown = chats[agentId] ?? [];
      const added = names.filter((name) => !shown.includes(name));
      if (added.length === 0) continue;
      chats[agentId] = [...shown, ...added];
      changed = true;
    }
    if (changed) await this.save();
  }

  /** One change at a time: a chat never loses an image that another one is letting go of. */
  private alone<Result>(task: () => Promise<Result>): Promise<Result> {
    const run = this.working.then(task);
    this.working = run.catch(() => undefined);
    return run;
  }

  private load(): Promise<StoreFile> {
    this.data ??= this.read().catch((error) => {
      this.data = null;
      throw error;
    });
    return this.data;
  }

  private async read(): Promise<StoreFile> {
    try {
      return fileSchema.parse(JSON.parse(await readFile(this.file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return { version: 1, chats: {} };
    }
  }

  private async save(): Promise<void> {
    await writeWhole(this.file, JSON.stringify(await this.load()));
  }
}

/** By its content; null for what is not an image. */
function nameOf(bytes: Uint8Array): string | null {
  const format = imageFormat(bytes);
  return format && `${createHash("sha256").update(bytes).digest("hex")}.${format}`;
}

async function sizeOf(file: string): Promise<number> {
  return (await stat(file).catch(() => null))?.size ?? 0;
}

async function remove(file: string): Promise<number> {
  const size = await sizeOf(file);
  await rm(file, { force: true });
  return size;
}

async function writeWhole(file: string, content: Uint8Array | string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const draft = `${file}.${process.pid}.tmp`;
  await writeFile(draft, content, { mode: 0o600 });
  await rename(draft, file);
}

let shared: ImageStore | null = null;

/** The plugin's one store: a second instance would write over the first one's file. */
export function imageStore(): ImageStore {
  shared ??= new ImageStore(resolveHome(process.env));
  return shared;
}
