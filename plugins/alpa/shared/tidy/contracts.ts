import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/** After how many days a conversation put away is deleted for good; 0 is never. */
export const DELETE_AFTER = [7, 30, 90, 0] as const;

export const tidySettings = defineSettings({
  id: "tidy",
  scope: "host",
  version: 1,
  schema: z.object({
    deleteAfterDays: z.union(DELETE_AFTER.map((days) => z.literal(days))).default(7),
  }),
});
export type DeleteAfter = (typeof DELETE_AFTER)[number];

const spaceSchema = z.object({ chats: z.number(), bytes: z.number() });

export const overviewSchema = z.object({
  /** What was put away on its own and is still here, the latest first. */
  archived: z.array(
    z.object({
      agentId: z.string(),
      title: z.string().nullable(),
      archivedAt: z.number(),
      /** Null for one that is kept. */
      deletesAt: z.number().nullable(),
    }),
  ),
  /** Every conversation with a date, put away by hand or imported ones included. */
  coming: z.object({ chats: z.number(), at: z.number() }).nullable(),
  last: spaceSchema.extend({ at: z.number() }).nullable(),
  total: spaceSchema,
});
export type Overview = z.infer<typeof overviewSchema>;

export const lookAtTidy = defineRpc({
  name: "tidy.look",
  input: z.object({}),
  output: overviewSchema,
});

export const restoreChat = defineRpc({
  name: "tidy.restore",
  input: z.object({ agentId: z.string() }),
  output: z.object({}),
});
