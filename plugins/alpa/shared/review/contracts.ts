import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/** Agent metadata: the user wants this chat's work reviewed. Absent means no. */
export const REVIEW_KEY = "alpa.review";

export const MAX_ROUNDS = 3;

/** For the goal's reviewer and the one that reads a turn's work. */
export const reviewSettings = defineSettings({
  id: "review",
  scope: "host",
  version: 1,
  schema: z.object({
    /** `provider/model`; null is the chat's own. */
    model: z.string().nullable().default(null),
    /** Reviews of one request: past the first, each reads what the agent did of the one before. */
    rounds: z.number().int().min(1).max(MAX_ROUNDS).default(1),
  }),
});

export const reviewViewSchema = z.object({
  agentId: z.string(),
  /** Set while the reviewer waits for a limit or a failure to pass. */
  delay: z.string().nullable(),
});
export type ReviewView = z.infer<typeof reviewViewSchema>;

export const stopReview = defineRpc({
  name: "review.stop",
  input: z.object({ agentId: z.string() }),
  output: z.object({}),
});

export const REVIEW_ROW = { kind: "review-done", version: 1 } as const;

/** A review with nothing for the agent to do. Its findings go to the agent as a message. */
export const reviewRowSchema = z.object({
  result: z.enum(["clean", "failed"]),
  model: z.string(),
  text: z.string(),
});
export type ReviewRow = z.infer<typeof reviewRowSchema>;
