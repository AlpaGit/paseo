import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { answerSchema, autoRowSchema, questionSchema } from "../../shared/decisions/contracts.js";
import { writeWhole } from "../write-file.js";

const askedSchema = z.object({
  question: questionSchema,
  answer: answerSchema.nullable(),
  /** Closed by the user without an answer. */
  dismissed: z.boolean(),
  /** The agent read this answer already, in a1pa: it goes in no message. */
  told: z.boolean().default(false),
  /** The answer it read in a1pa before the user changed it. */
  was: z.string().nullable().default(null),
});
export type Asked = z.infer<typeof askedSchema>;

const storedSetSchema = z.object({
  id: z.string(),
  askedAt: z.number(),
  /** When it came from a1pa: only what the user writes after that takes its place. */
  takenAt: z.number().optional(),
  questions: z.array(askedSchema),
  next: z.string().nullable(),
});
export type StoredSet = z.infer<typeof storedSetSchema>;

const messageSchema = z.object({
  /** Fixed before the first send: Paseo takes a message with a known id once. */
  id: z.string(),
  agentId: z.string(),
  text: z.string(),
  /** The line of the chat this answer changes, written with it. */
  row: autoRowSchema.optional(),
});
export type OutgoingMessage = z.infer<typeof messageSchema>;

const fileSchema = z.object({
  version: z.literal(1),
  chats: z.record(
    z.string(),
    z.object({
      workspaceId: z.string().nullable(),
      sets: z.array(storedSetSchema),
      automatic: z.array(autoRowSchema),
    }),
  ),
  /** Answers on their way to Paseo's own message queue, oldest first. */
  outbox: z.array(messageSchema),
  /** The sets that came from a1pa, kept once they are over so none comes back. */
  taken: z.array(z.string()).default([]),
});
type DecisionsFile = z.infer<typeof fileSchema>;
export type StoredChat = DecisionsFile["chats"][string];

/** Only what waits: a question leaves the file with its answer, so it stays a few kilobytes. */
export class DecisionStore {
  data: DecisionsFile = { version: 1, chats: {}, outbox: [], taken: [] };
  private readonly directory: string;
  private writing: Promise<void> = Promise.resolve();
  private pending: Promise<void> | null = null;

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
    this.data = fileSchema.parse(JSON.parse(text));
  }

  /** Writes what is in memory. Writes run one at a time, and those that pile up become one. */
  save(): Promise<void> {
    this.pending ??= this.writing.then(() => {
      this.pending = null;
      return writeWhole(this.file(), JSON.stringify(this.data));
    });
    this.writing = this.pending.catch(() => undefined);
    return this.pending;
  }

  private file(): string {
    return path.join(this.directory, "decisions.json");
  }
}
