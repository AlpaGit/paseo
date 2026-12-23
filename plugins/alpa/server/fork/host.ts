/**
 * The daemon service that copies an agent with its native session, which Paseo's plugin API does
 * not offer. The other side is packages/server/src/server/plugins/builtin/alpa-fork.ts.
 */
const HOST = Symbol.for("paseo.fork.alpa.fork");

interface Request {
  agentId: string;
  /** Called with the fork's ID before it does anything. */
  onFork(agentId: string): Promise<void>;
}

export interface ForkHost {
  copy(
    input: Request & {
      title: string | null;
      through: { seq: number } | { messageId: string } | null;
    },
  ): Promise<{ agentId: string; workspaceId: string | null } | null>;
  /** `copied` is false when the subagent starts from an excerpt of the chat instead. */
  delegate(
    input: Request & { title: string; task: string },
  ): Promise<{ agentId: string; copied: boolean }>;
}

export function forkHost(): ForkHost {
  const host = (globalThis as Record<symbol, unknown>)[HOST] as ForkHost | undefined;
  if (!host) throw new Error("The daemon is still starting");
  return host;
}
