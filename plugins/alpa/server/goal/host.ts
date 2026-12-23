interface GoalHost {
  /** While true, the end of a turn is not the end of the work: Paseo marks and tells nothing. */
  setGoesOn(agentId: string, goesOn: boolean): void;
  /** Marks the chat as finished and not read yet. */
  markUnread(agentId: string): Promise<void>;
}

/** The daemon's side is packages/server/src/server/plugins/builtin/alpa-goal.ts. */
export function goalHost(): GoalHost | null {
  const host = (globalThis as Record<symbol, unknown>)[Symbol.for("paseo.fork.alpa.goal")];
  return (host as GoalHost | undefined) ?? null;
}
