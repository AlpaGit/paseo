import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { z } from "zod";
import { i18n } from "@/i18n/i18next";
import type { ForkAgentBoundary } from "@/hooks/use-fork-agent";

const answerSchema = z.object({
  fork: z.object({ agentId: z.string(), workspaceId: z.string().nullable() }).nullable(),
  notice: z.string().nullable(),
});

export type ForkSessionAnswer = z.infer<typeof answerSchema>;

/**
 * Our fork's own way to fork: a copy of the agent's native session, made by the `alpa` plugin of
 * the host (plugins/alpa/server/fork). Null on a host without it. See FORK.md.
 */
export async function forkSession(
  client: DaemonClient,
  agentId: string,
  boundary: ForkAgentBoundary | undefined,
): Promise<ForkSessionAnswer | null> {
  const { boundaryCursor, boundaryMessageId } = boundary ?? {};
  let through: { seq: number } | { messageId: string } | null = null;
  if (boundaryCursor) through = { seq: boundaryCursor.seq };
  else if (boundaryMessageId) through = { messageId: boundaryMessageId };
  let answer: unknown;
  try {
    answer = await client.invokePluginRpc("alpa", "fork.copy", {
      agentId,
      through,
      locale: i18n.resolvedLanguage ?? "en",
    });
  } catch {
    // The plugin answers a session it cannot copy; it throws only where it does not run.
    return null;
  }
  return answerSchema.parse(answer);
}
