import { defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const MAX_QUERY_CHARS = 500;

export const foundMessageSchema = z.object({
  agentId: z.string(),
  provider: z.string(),
  workspaceId: z.string().nullable(),
  title: z.string().nullable(),
  project: z.string().nullable(),
  isArchived: z.boolean(),
  /** The message's number in its conversation. */
  seq: z.number(),
  time: z.number(),
  author: z.enum(["user", "assistant", "step"]),
  excerpt: z.string(),
  epoch: z.string(),
  /** Where to open the conversation: the message, or what was said before a step. */
  target: z.object({
    seq: z.number(),
    role: z.enum(["user", "assistant"]),
    /** What to show in it; empty for a step. */
    text: z.string(),
  }),
});
export type FoundMessage = z.infer<typeof foundMessageSchema>;

export const messageSearchEventSchema = z.object({
  /** Every message found so far, the best first. */
  messages: z.array(foundMessageSchema),
  /** How much of the conversations is indexed, from 0 to 1; null once all of it is. */
  progress: z.number().nullable(),
});
export type MessageSearchEvent = z.infer<typeof messageSearchEventSchema>;

/** Answers as the index is built, then ends. */
export const findMessages = defineSubscription({
  name: "history.search",
  input: z.object({
    query: z.string().max(MAX_QUERY_CHARS),
    /** What the agents did rather than what was said. */
    steps: z.boolean(),
  }),
  event: messageSearchEventSchema,
});
