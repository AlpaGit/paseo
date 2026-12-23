/**
 * Our fork's seam for the resumes of `plugins/alpa`, which runs in this process: an agent that a
 * limit or a passing failure stopped goes on by itself, so whoever waits for it is told nothing
 * yet. The other side is plugins/alpa/server/accounts/after-failure.ts. See FORK.md.
 */
const HOST = Symbol.for("paseo.fork.alpa.resume");

type GoesOn = (agentId: string, turnId: string, signal: AbortSignal) => Promise<boolean>;

/**
 * Resolves when it is known: true once another turn takes over, false when none will. That can be
 * hours. Rejects when `signal` aborts, or the plugin reloads: ask again.
 */
export async function goesOnAfterFailure(...ask: Parameters<GoesOn>): Promise<boolean> {
  const goesOn = Reflect.get(globalThis, HOST) as GoesOn | undefined;
  return (await goesOn?.(...ask)) ?? false;
}
