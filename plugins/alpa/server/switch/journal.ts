import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  countSchema,
  leftoverSchema,
  problemSchema,
  stageSchema,
} from "../../shared/switch/contracts.js";
import { questionSchema } from "../../shared/decisions/contracts.js";
import { replaceFile } from "../write-file.js";

const messageSchema = z.object({
  /** Fixed before the first send: Paseo takes a message with a known id once. */
  id: z.string(),
  text: z.string(),
  /** The agent it comes from; null for the user's own words. */
  from: z.string().nullable(),
});
export type Message = z.infer<typeof messageSchema>;

/** One conversation whose work goes on. */
const workSchema = z.object({
  agentId: z.string(),
  parentAgentId: z.string().nullable(),
  workspaceId: z.string().nullable(),
  /** What takes up its turn: `words.ts`. */
  resume: z.object({ why: z.enum(["cut", "limit"]), text: z.string() }).nullable(),
  /** What follows it, in order. */
  messages: z.array(messageSchema),
  questions: z.array(questionSchema),
  goal: z
    .object({
      objective: z.string(),
      state: z.enum(["on", "paused", "blocked"]),
      reason: z.string().nullable(),
    })
    .nullable(),
});
export type Work = z.infer<typeof workSchema>;

const timerSchema = z.object({
  scheduleId: z.string(),
  /** Its next time in a1pa; null for the one of its cadence. */
  next: z.number().nullable(),
});
export type TimerToStart = z.infer<typeof timerSchema>;

const fileSchema = z.object({
  version: z.literal(1),
  /** Names one move: what it starts twice is told by it. */
  id: z.string(),
  stage: stageSchema,
  files: z.array(z.string()),
  /** The user chose not to wait for what works in a1pa. */
  now: z.boolean(),
  /** By a1pa's ids, the accounts here. */
  accounts: z.record(z.string(), z.string()),
  /** Set once, before anything starts here: from then on a1pa is behind. */
  work: z.array(workSchema),
  timers: z.array(timerSchema),
  /** Agents whose messages are with Paseo. */
  sent: z.array(z.string()),
  counts: z.array(countSchema),
  leftovers: z.array(leftoverSchema),
  problem: problemSchema.nullable(),
  seen: z.boolean(),
  /** What a1pa is told on the way back. */
  back: z
    .object({ wentOn: z.array(z.string()), toSend: z.record(z.string(), z.array(z.string())) })
    .nullable()
    .default(null),
  doneAt: z.number().nullable(),
});
export type SwitchFile = z.infer<typeof fileSchema>;

export const NEVER: SwitchFile = {
  version: 1,
  id: "",
  stage: "idle",
  files: [],
  now: false,
  accounts: {},
  work: [],
  timers: [],
  sent: [],
  counts: [],
  leftovers: [],
  problem: null,
  seen: true,
  back: null,
  doneAt: null,
};

/** Where the move stands: read at the daemon's start, it goes on from there. */
export class SwitchJournal {
  private writing: Promise<void> = Promise.resolve();
  private readonly file: string;

  private constructor(
    home: string,
    public data: SwitchFile,
  ) {
    this.file = fileOf(home);
  }

  static async open(home: string): Promise<SwitchJournal> {
    try {
      const text = await readFile(fileOf(home), "utf8");
      return new SwitchJournal(home, fileSchema.parse(JSON.parse(text)));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return new SwitchJournal(home, NEVER);
    }
  }

  /** On the disk once it resolves. */
  async set(change: Partial<SwitchFile>): Promise<void> {
    this.data = { ...this.data, ...change };
    const text = JSON.stringify(this.data);
    const write = this.writing.then(() => this.write(text));
    this.writing = write.catch(() => undefined);
    await write;
  }

  private async write(text: string): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    // Through to the disk, which `writeWhole` does not wait for: a stage begins once it is told.
    const draft = `${this.file}.${process.pid}.tmp`;
    await writeFile(draft, text, { mode: 0o600, flush: true });
    await replaceFile(draft, this.file);
  }
}

function fileOf(home: string): string {
  return path.join(home, "alpa", "switch.json");
}
