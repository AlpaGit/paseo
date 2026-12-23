import { appendFile, mkdir, readFile, truncate } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const eventSchema = z.discriminatedUnion("t", [
  /** An import began, without the chats the user left out. */
  z.object({
    t: z.literal("start"),
    except: z.array(z.string()),
    /** The projects that asked for their `paseo.json`. */
    files: z.array(z.string()).default([]),
  }),
  z.object({ t: z.literal("end") }),
  z.object({ t: z.literal("workspace"), id: z.string() }),
  z.object({ t: z.literal("project"), id: z.string() }),
  /**
   * Rows about to be written: once they are, the history ends at `seq` and holds the chat up to
   * `pages`. Told before, so that after a cut the history itself says whether they are there.
   */
  z.object({
    t: z.literal("writing"),
    id: z.string(),
    pages: z.number(),
    seq: z.number(),
    /** The line that ends what came from a1pa is among them. */
    row: z.boolean(),
  }),
  /** The chat is here, whole, with its record. */
  z.object({ t: z.literal("chat"), id: z.string(), pages: z.number(), seq: z.number() }),
  z.object({ t: z.literal("removed"), id: z.string() }),
  /** A schedule about to be made, under a mark of its own. */
  z.object({ t: z.literal("scheduling"), key: z.string(), mark: z.string() }),
  z.object({ t: z.literal("schedule"), key: z.string(), id: z.string() }),
  /** A `paseo.json` about to be written in a project, and what it holds. */
  z.object({ t: z.literal("file"), folder: z.string(), hash: z.string() }),
  /** A room: told once before its log is in place, then once it is there, `whole`. */
  z.object({
    t: z.literal("room"),
    id: z.string(),
    pages: z.number(),
    /** Where its log ends then, and where it ended before. */
    size: z.number(),
    before: z.number(),
    whole: z.boolean(),
  }),
  /** An import taken back: what went. The rest was gone on with here, and stays. */
  z.object({
    t: z.literal("forget"),
    chats: z.array(z.string()).readonly(),
    workspaces: z.array(z.string()).readonly(),
    projects: z.array(z.string()).readonly(),
    schedules: z.array(z.string()).readonly(),
    files: z.array(z.string()).default([]),
    rooms: z.array(z.string()).default([]),
  }),
]);
type LedgerEvent = z.input<typeof eventSchema>;
export type KnownRoom = Pick<
  Extract<LedgerEvent, { t: "room" }>,
  "pages" | "size" | "before" | "whole"
>;

function whenMissing<T>(value: T): (error: NodeJS.ErrnoException) => T {
  return (error) => {
    if (error.code === "ENOENT") return value;
    throw error;
  };
}

interface Progress {
  /** Pages of its journal brought here, and the last sequence of its history then. */
  pages: number;
  seq: number;
  row: boolean;
}

export interface KnownChat extends Progress {
  /** Its record is stored: the user sees it. */
  whole: boolean;
  /** The user deleted it here: it does not come back. */
  removed: boolean;
}

interface Tracked extends KnownChat {
  next: Progress | null;
}

const NOTHING: Progress = { pages: 0, seq: 0, row: false };

/** What the imports made, one line per thing. A cut import goes on from its last line. */
export class Ledger {
  private readonly chats = new Map<string, Tracked>();
  private readonly timers = new Map<string, string>();
  private readonly marks = new Map<string, string>();
  readonly workspaces = new Set<string>();
  readonly projects = new Set<string>();
  /** The projects given a `paseo.json`, and what it held. */
  readonly files = new Map<string, string>();
  readonly rooms = new Map<string, KnownRoom>();
  /** The import that did not reach its end, as it was asked. */
  unfinished: { except: string[]; files: string[] } | null = null;

  private constructor(private readonly file: string) {}

  static async open(directory: string): Promise<Ledger> {
    await mkdir(directory, { recursive: true });
    const ledger = new Ledger(path.join(directory, "ledger.jsonl"));
    await ledger.repair();
    const text = await readFile(ledger.file, "utf8").catch(whenMissing(""));
    for (const line of text.split("\n")) {
      if (!line) continue;
      try {
        ledger.apply(eventSchema.parse(JSON.parse(line)));
      } catch (error) {
        console.warn("[import] a line of the ledger does not read", error);
      }
    }
    return ledger;
  }

  /**
   * Drops a last line that was cut: the next one would join it, and both be lost. What it told was
   * not done yet, or shows in what it told of.
   */
  private async repair(): Promise<void> {
    const bytes = await readFile(this.file).catch(whenMissing(Buffer.alloc(0)));
    const whole = bytes.lastIndexOf("\n") + 1;
    if (whole < bytes.length) await truncate(this.file, whole);
  }

  chat(id: string): KnownChat | undefined {
    return this.chats.get(id);
  }

  /** The chat as its history, which ends at `head`, shows it: a cut may have come either side of a write. */
  settle(id: string, head: number | null): KnownChat | undefined {
    const chat = this.chats.get(id);
    if (chat?.next && (head ?? 0) >= chat.next.seq) this.advance(chat);
    return chat;
  }

  chatIds(): string[] {
    return [...this.chats].filter(([, { removed }]) => !removed).map(([id]) => id);
  }

  room(id: string): KnownRoom | undefined {
    return this.rooms.get(id);
  }

  schedule(key: string): string | undefined {
    return this.timers.get(key);
  }

  /** The mark a timer's schedule was made under. */
  mark(key: string): string | undefined {
    return this.marks.get(key);
  }

  timerKeys(): string[] {
    return [...new Set([...this.marks.keys(), ...this.timers.keys()])];
  }

  async add(event: LedgerEvent): Promise<void> {
    try {
      await appendFile(this.file, `${JSON.stringify(event)}\n`);
    } catch (error) {
      // A full disk can take half of it.
      await this.repair();
      throw error;
    }
    this.apply(event);
  }

  private advance(chat: Tracked): void {
    if (chat.next) Object.assign(chat, chat.next);
    chat.next = null;
  }

  private apply(event: LedgerEvent): void {
    switch (event.t) {
      case "start":
        this.unfinished = { except: event.except, files: event.files ?? [] };
        return;
      case "end":
        this.unfinished = null;
        return;
      case "workspace":
        this.workspaces.add(event.id);
        return;
      case "project":
        this.projects.add(event.id);
        return;
      case "writing":
      case "chat":
      case "removed":
        this.applyToChat(event);
        return;
      case "scheduling":
        this.marks.set(event.key, event.mark);
        return;
      case "schedule":
        this.timers.set(event.key, event.id);
        return;
      case "forget":
        this.forget(event);
        return;
      case "file":
        this.files.set(event.folder, event.hash);
        return;
      case "room": {
        const { pages, size, before } = event;
        // Told anew before what a1pa added is there, it is still here.
        const whole = event.whole || this.rooms.get(event.id)?.whole === true;
        this.rooms.set(event.id, { pages, size, before, whole });
      }
    }
  }

  private applyToChat(event: Extract<LedgerEvent, { t: "writing" | "chat" | "removed" }>): void {
    switch (event.t) {
      case "writing": {
        const { pages, seq, row } = event;
        const chat = this.chats.get(event.id) ?? {
          ...NOTHING,
          whole: false,
          removed: false,
          next: null,
        };
        // One write follows another only once it is done.
        this.advance(chat);
        chat.next = { pages, seq, row };
        this.chats.set(event.id, chat);
        return;
      }
      case "chat": {
        const { pages, seq } = event;
        this.chats.set(event.id, {
          pages,
          seq,
          row: true,
          whole: true,
          removed: false,
          next: null,
        });
        return;
      }
      case "removed": {
        const known = this.chats.get(event.id);
        if (known) known.removed = true;
        return;
      }
    }
  }

  private forget(event: Extract<LedgerEvent, { t: "forget" }>): void {
    for (const id of event.chats) this.chats.delete(id);
    for (const id of event.workspaces) this.workspaces.delete(id);
    for (const id of event.projects) this.projects.delete(id);
    for (const key of event.schedules) {
      this.timers.delete(key);
      this.marks.delete(key);
    }
    for (const folder of event.files ?? []) this.files.delete(folder);
    for (const id of event.rooms ?? []) this.rooms.delete(id);
  }
}
