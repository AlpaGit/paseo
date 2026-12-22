import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * Copies a chat with its native session. The app calls it by name from its own fork menu
 * (packages/app/src/hooks/fork-session.ts).
 */
export const copyFork = defineRpc({
  name: "fork.copy",
  input: z.object({
    agentId: z.string(),
    /** The end of the reply the copy stops after; null copies the chat as it stands. */
    through: z
      .union([z.object({ seq: z.number() }), z.object({ messageId: z.string() })])
      .nullable(),
    locale: z.string(),
  }),
  output: z.object({
    /** Null when the provider cannot copy this session, or cannot cut it there. */
    fork: z.object({ agentId: z.string(), workspaceId: z.string().nullable() }).nullable(),
    /** What to tell the user when nothing was copied. */
    notice: z.string().nullable(),
  }),
});
