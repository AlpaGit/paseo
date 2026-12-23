import type { PluginHookContext } from "@getpaseo/plugin/server";
import { SWITCH_ROW, type SwitchRow, type WaitState } from "../../shared/accounts/contracts.js";
import type { AccountStore, Wait } from "./store.js";

type Paseo = PluginHookContext["paseo"];

/** A message Paseo did not take, or a chat that was busy, is tried again after this. */
const RETRY_MS = 60_000;
/** Between two chats brought from a1pa: each starts a CLI. */
const HANDED_INTERVAL_MS = 5_000;
/** Those that come later start behind the ones before, but not behind a limit of hours. */
const HANDED_SPREAD_MS = 10 * 60_000;
/** A timer set for hours misses a night's sleep: the clock is looked at this often while waiting. */
const CLOCK_CHECK_MS = 10 * 60_000;
/** A wait that has ended, kept with its counts until a turn answers. Never due by itself. */
const RESUMED = Number.MAX_SAFE_INTEGER;

function isPending(wait: Wait): boolean {
  return wait.until !== RESUMED;
}

export interface WaitsDeps {
  store: AccountStore;
  now(): number;
  log(message: string, error: unknown): void;
  /** Acts on a wait that is due. What it throws is tried again later. */
  wake(agentId: string): Promise<void>;
  /** The turn of a1pa's is in Paseo's hands. What it throws is tried again later. */
  taken(turn: { agentId: string; key: string }): Promise<void>;
}

type NewWait = Pick<Wait, "until" | "accountId" | "attempts" | "text" | "cause" | "tries">;

/**
 * The chats a limit or a failure stopped, each until its time comes. They live on disk, and one
 * timer serves them all: none runs when nothing waits.
 */
export class Waits {
  /** Chats whose wait is being acted on: the timer leaves them alone. */
  private readonly busy = new Map<string, Promise<void>>();
  private paseo: Paseo | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private isDisposed = false;

  constructor(private readonly deps: WaitsDeps) {}

  attach(paseo: Paseo): void {
    this.paseo = paseo;
    void this.schedule();
  }

  /** Resolves once what was being acted on is done: nothing starts after. */
  async dispose(): Promise<void> {
    this.isDisposed = true;
    if (this.timer) clearTimeout(this.timer);
    await Promise.allSettled(this.busy.values());
  }

  /** The wait, or what is left of it for its counts once its message is sent (`pending` false). */
  async get(agentId: string): Promise<(Wait & { pending: boolean }) | null> {
    const wait = (await this.deps.store.waits())[agentId];
    return wait ? { ...wait, pending: isPending(wait) } : null;
  }

  /** Starts a wait, with its line in the chat, which offers to stop it. */
  async open(agentId: string, wait: NewWait, row: SwitchRow) {
    const line = { id: `account-${crypto.randomUUID()}`, data: { ...row, wait: "open" as const } };
    const handed = (await this.deps.store.waits())[agentId]?.handed ?? null;
    const kept = { messageId: null, row: line, handed };
    await this.deps.store.setWait(agentId, { ...wait, ...kept });
    await this.write(agentId, line);
    await this.schedule();
  }

  /** Takes turns of a1pa's in: they start one after the other, those of a limit when it ends. */
  async take(turns: readonly { agentId: string; wait: Wait }[]): Promise<string[]> {
    const waiting = Object.values(await this.deps.store.waits()).filter(isPending);
    const last = Math.max(0, ...waiting.filter(({ handed }) => handed).map(({ until }) => until));
    const start = Math.max(this.deps.now(), Math.min(last, this.deps.now() + HANDED_SPREAD_MS));
    const spread = turns.map(({ agentId, wait }, index) => {
      const until = Math.max(wait.until, start + index * HANDED_INTERVAL_MS);
      return { agentId, wait: Object.assign(wait, { until }) };
    });
    const taken = await this.deps.store.handOver(spread);
    await this.schedule();
    return taken;
  }

  /** The line of a wait that began elsewhere. */
  async show(agentId: string, data: SwitchRow): Promise<void> {
    const row = { id: `account-${crypto.randomUUID()}`, data: { ...data, wait: "open" as const } };
    await this.change(agentId, { row });
    await this.write(agentId, row);
  }

  async change(agentId: string, patch: Partial<Wait>): Promise<void> {
    const wait = (await this.deps.store.waits())[agentId];
    if (wait) await this.deps.store.setWait(agentId, { ...wait, ...patch });
  }

  /** The message is Paseo's now. The counts stay until a turn answers or the user writes. */
  async sent(agentId: string, wait: Wait): Promise<void> {
    // Its turn may be over already, and the wait with it.
    if ((await this.deps.store.waits())[agentId]?.messageId === wait.messageId)
      await this.change(agentId, { until: RESUMED, messageId: null, row: null });
    await this.close(agentId, wait, "resumed");
    await this.tellTaken(agentId);
  }

  /** Whether there is nothing left but to say the turn was taken. */
  async isOnlyToTell(agentId: string): Promise<boolean> {
    const wait = await this.get(agentId);
    return wait?.pending === true && wait.text === "" && wait.handed !== null;
  }

  async tellTaken(agentId: string): Promise<void> {
    const key = (await this.deps.store.waits())[agentId]?.handed;
    if (!key) return;
    try {
      await this.deps.taken({ agentId, key });
    } catch (error) {
      const until = this.deps.now() + RETRY_MS;
      await this.change(agentId, { until, text: "", messageId: null });
      throw error;
    }
    const wait = (await this.deps.store.waits())[agentId];
    if (wait?.text === "") await this.deps.store.setWait(agentId, null);
    else await this.change(agentId, { handed: null });
  }

  /** Forgets a wait, and has its line say why. True when it was still to come. */
  async end(agentId: string, state: Exclude<WaitState, "open">): Promise<boolean> {
    const wait = await this.get(agentId);
    if (!wait) return false;
    // What was queued behind it in a1pa goes on without the resume it was to follow.
    if (wait.handed !== null) {
      const until = this.deps.now();
      await this.change(agentId, { until, text: "", messageId: null, row: null, cause: null });
      await this.schedule();
    } else {
      await this.deps.store.setWait(agentId, null);
    }
    await this.close(agentId, wait, state);
    return wait.pending;
  }

  async close(agentId: string, { row }: Pick<Wait, "row">, state: WaitState): Promise<void> {
    if (row) await this.write(agentId, { id: row.id, data: { ...row.data, wait: state } });
  }

  async postpone(agentId: string): Promise<void> {
    const wait = await this.get(agentId);
    if (!wait?.pending) return;
    const until = Math.max(wait.until, this.deps.now() + RETRY_MS);
    await this.change(agentId, { until });
  }

  /** One action at a time per chat. What fails is tried again later: the wait is still there. */
  async act(agentId: string, run: () => Promise<void>): Promise<void> {
    const before = this.busy.get(agentId);
    const action = (async () => {
      await before?.catch(() => undefined);
      try {
        await run();
      } catch (error) {
        await this.postpone(agentId);
        throw error;
      }
    })();
    this.busy.set(agentId, action);
    try {
      await action;
    } finally {
      if (this.busy.get(agentId) === action) this.busy.delete(agentId);
      await this.schedule();
    }
  }

  async schedule(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const due = Object.entries(await this.deps.store.waits())
      .filter(([agentId, wait]) => isPending(wait) && !this.busy.has(agentId))
      .map(([, wait]) => wait.until);
    if (due.length === 0 || !this.paseo || this.isDisposed) return;
    const delay = Math.min(Math.max(Math.min(...due) - this.deps.now(), 0), CLOCK_CHECK_MS);
    if (this.timer) return;
    this.timer = setTimeout(() => void this.wakeDue(), delay);
    this.timer.unref();
  }

  private async wakeDue(): Promise<void> {
    const now = this.deps.now();
    const waits = Object.entries(await this.deps.store.waits());
    await Promise.all(
      waits
        .filter(
          ([agentId, wait]) => isPending(wait) && wait.until <= now && !this.busy.has(agentId),
        )
        .map(([agentId]) =>
          this.act(agentId, () => this.deps.wake(agentId)).catch((error: unknown) =>
            this.deps.log("could not resume a chat", error),
          ),
        ),
    );
    await this.schedule();
  }

  /** The same id again replaces the line where it stands. */
  private async write(agentId: string, { id, data }: NonNullable<Wait["row"]>): Promise<void> {
    await this.paseo?.agents
      .ref(agentId)
      .timeline.append({ type: "plugin", id, ...SWITCH_ROW, data })
      .catch((error: unknown) => this.deps.log("could not add a line to the chat", error));
  }
}
