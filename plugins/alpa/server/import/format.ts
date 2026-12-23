import { createReadStream } from "node:fs";
import type { Duplex } from "node:stream";
import { z } from "zod";

/** What `a1pa-tui export-all` writes, as far as the import reads it: a1pa's docs/STORAGE.md §9. */
export const FORMAT_VERSION = 1;

const everySchema = z.union([z.object({ minutes: z.number() }), z.object({ cron: z.string() })]);
export type Every = z.infer<typeof everySchema>;

const pickSchema = z.object({
  connector: z.string(),
  model: z.string(),
  effort: z.string().optional(),
});
export type Pick = z.infer<typeof pickSchema>;

const wakeSchema = z.object({
  name: z.string(),
  every: everySchema,
  text: z.string(),
  left: z.number().optional(),
  until: z.number().optional(),
  /** When it is next due. */
  next: z.number().optional(),
  paused: z.boolean().default(false),
});

const scheduleSchema = wakeSchema.extend({
  id: z.string(),
  text: z.string().default(""),
  folders: z.array(z.string()).default([]),
  pick: pickSchema.optional(),
  mode: z.string().optional(),
  settle: z.boolean().default(true),
});
export type Schedule = z.infer<typeof scheduleSchema>;

const questionSchema = z.object({
  question: z.object({
    text: z.string(),
    context: z.string().default(""),
    choices: z
      .array(
        z.object({
          label: z.string(),
          detail: z.string().default(""),
          recommended: z.boolean().default(false),
        }),
      )
      .default([]),
    multi: z.boolean().default(false),
    blocks: z.boolean().default(false),
  }),
  answered: z.boolean(),
  /** Those of one call of `ask` share it: their answers leave together. */
  set: z.number().default(0),
  /** Not said of a secret one. */
  answer: z
    .union([z.object({ picked: z.array(z.number()) }), z.object({ own: z.string() })])
    .optional(),
  told: z.boolean().default(false),
  was: z.string().optional(),
  /** Its answer goes to another chat: a list of points asked it. */
  elsewhere: z.boolean().default(false),
  /** A tool of the CLI's own asked it, and ended with its turn. */
  held: z.boolean().default(false),
  next: z.string().optional(),
});

/** A message with the files joined to it: each one's name in a1pa's store, then the user's. */
const waitingSchema = z.object({
  text: z.string(),
  files: z.array(z.tuple([z.string(), z.string()])).default([]),
});
export type Waiting = z.infer<typeof waitingSchema>;

const conversationSchema = z.object({
  id: z.string(),
  title: z.string(),
  created: z.number(),
  updated: z.number(),
  pages: z.number().optional(),
  file: z.object({ path: z.string(), pages: z.number(), messages: z.number() }).optional(),
  project: z.string().optional(),
  folders: z.array(z.string()).default([]),
  pick: pickSchema.optional(),
  mode: z.string().optional(),
  session: z
    .object({
      connector: z.string(),
      id: z.string(),
      upto: z.number(),
      /** Its original's, which may have gone on since: this fork never answered on its own. */
      to_copy: z.boolean().default(false),
    })
    .optional(),
  settled: z.boolean().default(false),
  pinned: z.number().optional(),
  snoozed: z.number().optional(),
  launched_by: z.string().optional(),
  draft: z.string().default(""),
  draft_files: waitingSchema.shape.files,
  queue: z.array(waitingSchema).default([]),
  /** What a1pa was in the middle of when it let go: `docs/STORAGE.md` §9. */
  cut: z.boolean().default(false),
  waiting: z.array(z.number()).default([]),
  unsent: z.array(waitingSchema).default([]),
  reports: z.array(z.string()).default([]),
  auto_answers: z.boolean().optional(),
  review: z.boolean().optional(),
  wakes: z.array(wakeSchema).default([]),
  questions: z.array(questionSchema).default([]),
  goal: z
    .object({
      text: z.string(),
      state: z.string().default("on"),
      why: z.string().optional(),
    })
    .optional(),
  room: z
    .object({
      projects: z.array(z.string()).default([]),
      with: z.array(z.string()).default([]),
      without: z.array(z.string()).default([]),
      off: z.array(z.string()).default([]),
      /** The room's messages each member had read. */
      read: z.record(z.string(), z.number()).default({}),
    })
    .optional(),
});
export type Conversation = z.infer<typeof conversationSchema>;

export const headerSchema = z.object({
  format: z.literal("a1pa-export"),
  version: z.literal(FORMAT_VERSION),
  files: z.string(),
  connectors: z.array(
    z.object({
      id: z.string(),
      kind: z.string(),
      name: z.string().optional(),
      home: z.string().optional(),
    }),
  ),
  projects: z.array(z.object({ folder: z.string(), name: z.string() })),
  conversations: z.array(conversationSchema),
  schedules: z.array(scheduleSchema),
  schedules_unread: z.number(),
  presets: z
    .array(
      z.object({
        name: z.string(),
        connector: z.string(),
        model: z.string(),
        effort: z.string().nullish(),
        mode: z.string().nullish(),
        when: z.string().nullish(),
      }),
    )
    .default([]),
  /** a1pa's own settings: `switch` reads those it carries over. */
  settings: z.record(z.string(), z.unknown()).default({}),
  work_lists: z.array(z.object({ id: z.string(), title: z.string() })),
});
export type Header = z.infer<typeof headerSchema>;

export type Kind = "user" | "a1pa" | "tool" | "echo" | "work" | "ai" | "note";

export interface Message {
  i: number;
  kind: Kind;
  at: number;
  text: string;
  images?: string[];
}

/** Pages a1pa could not read on its disk. */
export interface Gap {
  i: number;
  lost: number;
}

/** In every Node that Paseo runs on (22.16 or later), and not in the types this package has. */
function createZstdDecompress(): Duplex {
  const zlib = process.getBuiltinModule("node:zlib") as unknown as {
    createZstdDecompress(): Duplex;
  };
  return zlib.createZstdDecompress();
}

/** The lines of a chat's file, in order, a chunk of it in memory at a time. */
export async function* readMessages(file: string): AsyncGenerator<Message | Gap> {
  const source = createReadStream(file);
  const plain = createZstdDecompress();
  source.once("error", (error) => plain.destroy(error));
  let kept: Buffer[] = [];
  try {
    for await (const chunk of source.pipe(plain) as AsyncIterable<Buffer>) {
      let start = 0;
      for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, start)) {
        const part = chunk.subarray(start, end);
        // Bytes, not text: a character can straddle two chunks.
        const line = kept.length === 0 ? part : Buffer.concat([...kept, part]);
        kept = [];
        start = end + 1;
        yield JSON.parse(line.toString("utf8")) as Message | Gap;
      }
      if (start < chunk.length) kept.push(chunk.subarray(start));
    }
  } finally {
    source.destroy();
    plain.destroy();
  }
}
