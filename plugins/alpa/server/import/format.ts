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
  paused: z.boolean().default(false),
});

const scheduleSchema = wakeSchema.extend({
  id: z.string(),
  text: z.string().default(""),
  folders: z.array(z.string()).default([]),
  pick: pickSchema.optional(),
  mode: z.string().optional(),
  next: z.number().optional(),
  settle: z.boolean().default(true),
});
export type Schedule = z.infer<typeof scheduleSchema>;

const questionSchema = z.object({
  question: z.object({
    text: z.string(),
    choices: z
      .array(z.object({ label: z.string(), recommended: z.boolean().default(false) }))
      .default([]),
  }),
  answered: z.boolean(),
});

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
  queue: z.array(z.object({ text: z.string() })).default([]),
  wakes: z.array(wakeSchema).default([]),
  questions: z.array(questionSchema).default([]),
  goal: z.object({ text: z.string() }).optional(),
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
