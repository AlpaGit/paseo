import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const fileSchema = z.object({ version: z.literal(1), chats: z.array(z.string()) });

/**
 * The chats the user allowed to send on Discord without asking, by agent ID. It is kept here and not
 * in the agent's metadata, which a fork or an import may copy: another chat has another ID, so a
 * permission never follows.
 */
export class AllowedChats {
  private chats: Promise<Set<string>> | null = null;
  private writing: Promise<void> = Promise.resolve();
  private readonly file: string;

  constructor(paseoHome: string) {
    this.file = path.join(paseoHome, "alpa", "discord.json");
  }

  async has(agentId: string): Promise<boolean> {
    return (await this.load()).has(agentId);
  }

  async list(): Promise<string[]> {
    return [...(await this.load())];
  }

  async add(agentId: string): Promise<void> {
    const chats = await this.load();
    if (chats.has(agentId)) return;
    chats.add(agentId);
    await this.save(chats);
  }

  async remove(agentId: string): Promise<void> {
    const chats = await this.load();
    if (chats.delete(agentId)) await this.save(chats);
  }

  private load(): Promise<Set<string>> {
    this.chats ??= this.read();
    return this.chats;
  }

  /** A file that is missing or unreadable allows nobody: the user is asked again. */
  private async read(): Promise<Set<string>> {
    try {
      return new Set(fileSchema.parse(JSON.parse(await readFile(this.file, "utf8"))).chats);
    } catch (error) {
      const isMissing = error instanceof Error && "code" in error && error.code === "ENOENT";
      if (!isMissing) console.warn("[discord] the allowed chats could not be read", error);
      return new Set();
    }
  }

  private async save(chats: ReadonlySet<string>): Promise<void> {
    const written = this.writing.then(async () => {
      await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
      const temporary = `${this.file}.${process.pid}.tmp`;
      const content = JSON.stringify({ version: 1, chats: [...chats] });
      await writeFile(temporary, content, { mode: 0o600 });
      await rename(temporary, this.file);
      return undefined;
    });
    this.writing = written.catch(() => undefined);
    await written;
  }
}
