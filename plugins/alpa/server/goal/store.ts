import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { goalStateSchema, stepSchema } from "../../shared/goal/contracts.js";
import { writeWhole } from "../write-file.js";

const messageSchema = z.object({
  /** Fixed before the first send: Paseo takes a message with a known id once. */
  id: z.string(),
  text: z.string(),
});
export type OutgoingMessage = z.infer<typeof messageSchema>;

const goalSchema = z.object({
  id: z.string(),
  workspaceId: z.string().nullable(),
  objective: z.string(),
  state: goalStateSchema,
  step: stepSchema,
  turns: z.number(),
  maxTurns: z.number().nullable(),
  /** The turn that limit counts from: when it was set, or the goal resumed. */
  countedFrom: z.number(),
  /** Turns in a row without any tool call. */
  idle: z.number(),
  reason: z.string().nullable(),
  next: z.string().nullable(),
  limited: z.boolean(),
  /** Where the chat stood when the goal was set, and at the last verdict. */
  startedAt: z.number(),
  readUpTo: z.number(),
  /** What the agent said of it through the tool, for want of a reviewer. */
  declared: z.object({ status: z.enum(["complete", "blocked"]), reason: z.string() }).nullable(),
  reviewerId: z.string().nullable(),
  /** The next message, until Paseo's queue has it. */
  message: messageSchema.nullable(),
  /** `taken` from a1pa: still until a turn starts. `left`: given back to a1pa. */
  moving: z.enum(["taken", "left"]).nullable().default(null),
});
export type Goal = z.infer<typeof goalSchema>;

const reviewSchema = z.object({
  /** The work to read starts after this. */
  from: z.number(),
  /** Reviews of this request so far. */
  rounds: z.number(),
  /** The goal that was met, when the work is a goal's. */
  goal: z.string().nullable(),
  /** `due`: a turn did work and its review is not over. `told`: the agent answers its findings. */
  state: z.enum(["due", "told"]),
  reviewerId: z.string().nullable(),
  message: messageSchema.nullable(),
});
export type PendingReview = z.infer<typeof reviewSchema>;

const fileSchema = z.object({
  version: z.literal(1),
  goals: z.record(z.string(), goalSchema),
  reviews: z.record(z.string(), reviewSchema),
  /** The goals a move from a1pa brought, as `<move>/<agent>`: kept once they are met or stopped. */
  taken: z.array(z.string()).default([]),
});

/** What is at work, by chat: a goal that is met and a review that is over leave the file. */
export class GoalStore {
  goals: Record<string, Goal> = {};
  reviews: Record<string, PendingReview> = {};
  taken: string[] = [];
  private readonly directory: string;
  private writing: Promise<void> = Promise.resolve();
  private pending: Promise<void> | null = null;
  private isClosed = false;

  constructor(home: string) {
    this.directory = path.join(home, "alpa");
  }

  async load(): Promise<void> {
    let text: string;
    try {
      text = await readFile(this.file(), "utf8");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
      throw error;
    }
    const { goals, reviews, taken } = fileSchema.parse(JSON.parse(text));
    this.goals = goals;
    this.reviews = reviews;
    this.taken = taken;
  }

  /** Writes what is in memory. Writes run one at a time, and those that pile up become one. */
  save(): Promise<void> {
    if (this.isClosed) return this.writing;
    this.pending ??= this.writing.then(() => {
      this.pending = null;
      const { goals, reviews, taken } = this;
      return writeWhole(this.file(), JSON.stringify({ version: 1, goals, reviews, taken }));
    });
    this.writing = this.pending.catch(() => undefined);
    return this.pending;
  }

  /** What ends after this is no longer its to write: the next instance has the file. */
  close(): void {
    this.isClosed = true;
  }

  private file(): string {
    return path.join(this.directory, "goals.json");
  }
}
