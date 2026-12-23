/**
 * Our fork's seam for the goals of `plugins/alpa`, which runs in this process: a chat whose agent
 * goes on by itself after a turn has not finished. The other side is
 * plugins/alpa/server/goal/host.ts. See FORK.md.
 */
const HOST = Symbol.for("paseo.fork.alpa.goal");

const goingOn = new Set<string>();

export function goesOn(agentId: string): boolean {
  return goingOn.has(agentId);
}

export function exposeGoalHost(agents: { markAgentUnread(agentId: string): Promise<void> }): void {
  Reflect.set(globalThis, HOST, {
    setGoesOn(agentId: string, on: boolean) {
      if (on) goingOn.add(agentId);
      else goingOn.delete(agentId);
    },
    markUnread: (agentId: string) => agents.markAgentUnread(agentId),
  });
}
