import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

/** Agent metadata: the a1pa chat it came from, and what its first message does. */
export const IMPORT_KEY = "alpa.import";

/** The CLIs whose sessions a1pa's chats run on, by Paseo's provider ids. */
export const cliSchema = z.enum(["claude", "codex", "antigravity"]);
export type Cli = z.infer<typeof cliSchema>;

/**
 * How a chat goes on here. `session`: its first message copies a1pa's own session and resumes the
 * copy. `partial`: the same, for a session that has not seen the last messages, which go with that
 * first message. `history`: no session is left to copy, so the first message carries the end of
 * the history.
 */
export const contextSchema = z.enum(["session", "partial", "history"]);
export type Context = z.infer<typeof contextSchema>;

const nativeSchema = z.object({
  cli: cliSchema,
  id: z.string(),
  /** The account's folder in a1pa that holds the session. */
  home: z.string(),
});
export type NativeSession = z.infer<typeof nativeSchema>;

export const importMetadataSchema = z.object({
  id: z.string(),
  /** Pages of a1pa's journal brought here so far. */
  pages: z.number(),
  context: contextSchema,
  session: nativeSchema.nullable(),
  /**
   * `waiting` until the first message. A copy that failed once is tried again by the next message,
   * and given up for the history after that.
   */
  first: z.enum(["waiting", "failed", "done"]),
});
export type ImportMetadata = z.infer<typeof importMetadataSchema>;

const chatSchema = z.object({
  id: z.string(),
  title: z.string(),
  updatedAt: z.number(),
  archived: z.boolean(),
  context: contextSchema,
  /** Chats it launched, at any depth: they come with it. */
  children: z.number(),
  state: z.enum(["new", "grown", "here", "continued", "removed"]),
});
export type FoundChat = z.infer<typeof chatSchema>;

const projectSchema = z.object({
  folder: z.string().nullable(),
  name: z.string(),
  chats: z.array(chatSchema),
});
export type FoundProject = z.infer<typeof projectSchema>;

/** Something of a1pa with no equivalent here: named in the report, kept in the import's folder. */
const leftSchema = z.object({
  id: z.string(),
  kind: z.enum([
    "account",
    "room",
    "goal",
    "work_list",
    "queue",
    "ended_schedule",
    "unread_schedule",
  ]),
  title: z.string(),
  detail: z.string().nullable(),
});
export type LeftOut = z.infer<typeof leftSchema>;

const timerSchema = z.object({
  /** Its schedule here, null until it is imported. */
  scheduleId: z.string().nullable(),
  kind: z.enum(["wake", "task"]),
  name: z.string(),
  chat: z.string().nullable(),
  cadence: z.union([z.object({ minutes: z.number() }), z.object({ cron: z.string() })]),
  /** Whether a1pa itself still runs it. */
  runsInA1pa: z.boolean(),
  status: z.enum(["paused", "active", "completed"]).nullable(),
});
export type Timer = z.infer<typeof timerSchema>;

export const runSchema = z.object({
  phase: z.enum(["idle", "running", "stopping", "undoing"]),
  done: z.number(),
  total: z.number(),
  messages: z.number(),
  /** The chat being written. */
  title: z.string().nullable(),
  /** Why the last run stopped before its end; null when it did not. */
  error: z.string().nullable(),
  /** A run was cut: the next start goes on from there. */
  interrupted: z.boolean(),
});
export type Run = z.infer<typeof runSchema>;

const foundSchema = z.object({
  projects: z.array(projectSchema),
  timers: z.array(timerSchema),
  left: z.array(leftSchema),
  /** Where what has no equivalent is kept once imported. */
  keptIn: z.string(),
  imported: z.number(),
});

export const lookSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("missing") }),
  /** This a1pa has no `export-all` yet. */
  z.object({ state: z.literal("outdated") }),
  z.object({ state: z.literal("failed"), message: z.string() }),
  z.object({ state: z.literal("found"), found: foundSchema }),
]);
export type Look = z.infer<typeof lookSchema>;

export const lookInA1pa = defineRpc({
  name: "import.look",
  input: z.object({}),
  output: lookSchema,
});

export const startImport = defineRpc({
  name: "import.start",
  /**
   * The chats left out, by their a1pa id; what they launched stays out with them. Null goes on
   * with the import that was cut, as it was asked.
   */
  input: z.object({ except: z.array(z.string()).nullable() }),
  output: z.object({}),
});

export const stopImport = defineRpc({
  name: "import.stop",
  input: z.object({}),
  output: z.object({}),
});

/** Takes back all that was imported, but the chats the user went on with here. */
export const undoImport = defineRpc({
  name: "import.undo",
  input: z.object({}),
  output: z.object({}),
});

export const resumeTimer = defineRpc({
  name: "import.timer.resume",
  input: z.object({ scheduleId: z.string() }),
  output: z.object({}),
});

export const followImport = defineSubscription({
  name: "import.follow",
  input: z.object({}),
  event: runSchema,
});

export const IMPORT_ROW = { kind: "imported-chat", version: 1 } as const;

/** The line at the end of what came from a1pa. The app words it in the reader's language. */
export const importRowSchema = z.object({
  at: z.number(),
  context: contextSchema,
  cli: cliSchema.nullable(),
  /** Questions a1pa's agent was still waiting on. */
  questions: z.array(
    z.object({
      text: z.string(),
      choices: z.array(z.object({ label: z.string(), recommended: z.boolean() })),
    }),
  ),
  goal: z.string().nullable(),
  draft: z.string().nullable(),
  queue: z.array(z.string()),
});
export type ImportRow = z.infer<typeof importRowSchema>;
