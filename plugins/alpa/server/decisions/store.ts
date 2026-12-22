import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { answerSchema, autoRowSchema, questionSchema } from "../../shared/decisions/contracts.js";

const askedSchema = z.object({
  question: questionSchema,
  answer: answerSchema.nullable(),
  /** Closed by the user without an answer. */
  dismissed: z.boolean(),
});
export type Asked = z.infer<typeof askedSchema>;

const storedSetSchema = z.object({
  id: z.string(),
  askedAt: z.number(),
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
});
type DecisionsFile = z.infer<typeof fileSchema>;
export type StoredChat = DecisionsFile["chats"][string];

/** Only what waits: a question leaves the file with its answer, so it stays a few kilobytes. */
export class DecisionStore {
  data: DecisionsFile = { version: 1, chats: {}, outbox: [] };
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
      return this.write(JSON.stringify(this.data));
    });
    this.writing = this.pending.catch(() => undefined);
    return this.pending;
  }

  private file(): string {
    return path.join(this.directory, "decisions.json");
  }

  private async write(text: string): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const temporary = `${this.file()}.${process.pid}.tmp`;
    await writeFile(temporary, text, { mode: 0o600 });
    await rename(temporary, this.file());
  }
}
