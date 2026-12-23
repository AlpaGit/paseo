/** The daemon's side is packages/server/src/server/plugins/builtin/alpa-resume.ts. */
const HOST = Symbol.for("paseo.fork.alpa.resume");
/** Paseo tells of a failed turn on two paths: the one this plugin hears may be the later. */
const HEARD_WITHIN_MS = 5_000;
/** Turns remembered for each chat: a late question is about one of the last. */
const REMEMBERED = 5;

interface EndedTurn {
  turnId: string | null;
  /** Settles once this plugin has decided what follows. */
  handled: Promise<unknown>;
  /** Another turn began since. */
  isOvertaken: boolean;
}

export interface AfterFailureDeps {
  /** A resume to come, one already in Paseo's queue, or none. */
  resume(agentId: string): Promise<"to come" | "sent" | "none">;
}

/**
 * Whether a chat whose turn failed goes on by itself, for the agents that wait for it: told of the
 * failure at once, a parent would do again the work its child resumes later.
 */
export class AfterFailure {
  private readonly turns = new Map<string, EndedTurn[]>();
  private readonly listeners = new Map<string, Set<() => void>>();
  private readonly stopped = new AbortController();

  constructor(private readonly deps: AfterFailureDeps) {}

  /** Answers the daemon until `dispose`. */
  expose(): void {
    Reflect.set(globalThis, HOST, this.ask);
  }

  /** What is asked is asked again, of the instance that comes next. */
  dispose(): void {
    if (Reflect.get(globalThis, HOST) === this.ask) Reflect.deleteProperty(globalThis, HOST);
    this.stopped.abort(new Error("The accounts are reloading"));
  }

  private readonly ask = (agentId: string, turnId: string, signal: AbortSignal) =>
    this.goesOn(agentId, turnId, signal);

  turnStarted(agentId: string): void {
    for (const turn of this.turns.get(agentId) ?? []) turn.isOvertaken = true;
    this.changed(agentId);
  }

  turnEnded(agentId: string, turnId: string | null, handled: Promise<unknown>): void {
    this.remember(agentId, { turnId, handled, isOvertaken: false });
    this.changed(agentId);
  }

  /** Its resume was set, sent or given up. */
  changed(agentId: string): void {
    for (const listener of this.listeners.get(agentId) ?? []) listener();
  }

  forget(agentId: string): void {
    this.turns.delete(agentId);
    this.changed(agentId);
  }

  async goesOn(agentId: string, turnId: string, signal: AbortSignal): Promise<boolean> {
    const until = AbortSignal.any([signal, this.stopped.signal]);
    until.throwIfAborted();
    const turn = await this.find(agentId, turnId, until);
    await turn.handled.catch(() => undefined);
    for (;;) {
      until.throwIfAborted();
      // Listening first: what changes during the read is not missed.
      const change = this.nextChange(agentId, until);
      try {
        if (turn.isOvertaken) return true;
        const resume = await this.deps.resume(agentId);
        if (turn.isOvertaken || resume === "sent") return true;
        if (resume === "none") return false;
        await change.happened;
      } finally {
        change.stop();
      }
    }
  }

  private async find(agentId: string, turnId: string, signal: AbortSignal): Promise<EndedTurn> {
    const known = () =>
      this.turns.get(agentId)?.findLast((turn) => turn.turnId === turnId || turn.turnId === null);
    let turn = known();
    if (turn) return turn;
    // Before a restart: only the resume on disk is left of it.
    const before = { turnId, handled: Promise.resolve(), isOvertaken: false };
    if ((await this.deps.resume(agentId)) === "none") {
      const change = this.nextChange(agentId, signal, HEARD_WITHIN_MS);
      try {
        turn = known();
        if (!turn) await change.happened;
      } finally {
        change.stop();
      }
    }
    turn = known();
    if (turn) return turn;
    this.remember(agentId, before);
    return before;
  }

  private remember(agentId: string, turn: EndedTurn): void {
    this.turns.set(agentId, [...(this.turns.get(agentId) ?? []), turn].slice(-REMEMBERED));
  }

  private nextChange(agentId: string, signal: AbortSignal, withinMs?: number) {
    let resolve = () => {};
    let reject: (reason: unknown) => void = () => {};
    const happened = new Promise<void>((onChange, onAbort) => {
      resolve = onChange;
      reject = onAbort;
    });
    // Nobody may be waiting for it when it is aborted.
    happened.catch(() => undefined);
    const listeners = this.listeners.get(agentId) ?? new Set();
    this.listeners.set(agentId, listeners.add(resolve));
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    const timer = withinMs === undefined ? undefined : setTimeout(resolve, withinMs);
    const stop = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      listeners.delete(resolve);
      if (listeners.size === 0 && this.listeners.get(agentId) === listeners)
        this.listeners.delete(agentId);
    };
    return { happened, stop };
  }
}
