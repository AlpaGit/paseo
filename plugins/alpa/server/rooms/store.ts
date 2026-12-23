import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const roomSchema = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: z.number(),
  lastPostAt: z.number().nullable(),
  /** The project whose chats are its members; null for a room the user made. */
  projectKey: z.string().nullable(),
  /** Chats the user put in it, or that joined by speaking there. */
  added: z.array(z.string()),
  /** Chats the rule puts in it, which the user took out. */
  removed: z.array(z.string()),
  disconnected: z.array(z.string()),
  /** Where each member goes on reading, as a place in the room's log. */
  read: z.record(z.string(), z.number()),
});
export type Room = z.infer<typeof roomSchema>;

const deliverySchema = z.object({
  /** Fixed before the first send: Paseo takes a message with a known ID once. */
  id: z.string(),
  agentId: z.string(),
  /** The agent it comes from; null for the user's words. */
  fromAgentId: z.string().nullable(),
  text: z.string(),
});
export type Delivery = z.infer<typeof deliverySchema>;

const fileSchema = z.object({
  version: z.literal(1),
  rooms: z.array(roomSchema),
  /** What a post still owes the members it names, until Paseo's own queue has it. */
  outbox: z.array(deliverySchema),
});
type RoomsFile = z.infer<typeof fileSchema>;

/** The rooms and who is in them. What is said is in each room's log, so this stays small. */
export class RoomStore {
  data: RoomsFile = { version: 1, rooms: [], outbox: [] };
  private loading: Promise<void> | null = null;
  private writing: Promise<void> = Promise.resolve();
  private pending: Promise<void> | null = null;

  constructor(private readonly directory: string) {}

  load(): Promise<void> {
    this.loading ??= this.read();
    return this.loading;
  }

  room(id: string): Room | undefined {
    return this.data.rooms.find((room) => room.id === id);
  }

  /** Writes what is in memory. Writes run one at a time, and those that pile up become one. */
  save(): Promise<void> {
    this.pending ??= this.writing.then(() => {
      this.pending = null;
      return this.write(JSON.stringify(this.data));
    });
    this.writing = this.pending.catch(() => undefined);
    return this.pending;
  }

  private file(): string {
    return path.join(this.directory, "rooms.json");
  }

  private async read(): Promise<void> {
    let text: string;
    try {
      text = await readFile(this.file(), "utf8");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
      throw error;
    }
    this.data = fileSchema.parse(JSON.parse(text));
  }

  private async write(text: string): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const temporary = `${this.file()}.${process.pid}.tmp`;
    await writeFile(temporary, text, { mode: 0o600 });
    await rename(temporary, this.file());
  }
}
