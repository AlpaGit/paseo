import type { UsageWindow } from "../../shared/accounts/contracts.js";
import type { AlpaHost, HostUsage } from "./host.js";
import { accountEnv } from "./logins.js";
import type { Account, AccountStore, Reading } from "./store.js";
import { KIND_PROVIDER } from "../../shared/accounts/names.js";

export const NEVER_READ: Reading = {
  key: null,
  email: null,
  plan: null,
  state: "unknown",
  windows: [],
  readAt: null,
};

function toWindows(
  windows: readonly {
    id: string;
    label: string;
    usedPct?: number | null;
    resetsAt?: string | null;
    durationSeconds?: number;
  }[],
): UsageWindow[] {
  return windows.flatMap((window) => {
    if (typeof window.usedPct !== "number") return [];
    const resetsAt = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
    return [
      {
        id: window.id,
        label: window.label,
        usedPct: window.usedPct,
        resetsAt: Number.isNaN(resetsAt) ? null : resetsAt,
        durationSeconds: window.durationSeconds ?? null,
      },
    ];
  });
}

/** Codex names its plans in lower case ("plus"), Claude does not. */
function capitalized(plan: string | undefined): string | null {
  return plan ? plan.charAt(0).toUpperCase() + plan.slice(1) : null;
}

/**
 * What Paseo now knows of a login, over what was last read of it. An idle account's token expires
 * within hours and only its CLI refreshes it, so the last numbers stay: they can only have gone down.
 */
export function mergeReading(previous: Reading, found: HostUsage, provider: string): Reading {
  if (found === null) return previous;
  const entry = found.find((candidate) => candidate.sourceId === provider);
  if (!entry) return { ...NEVER_READ, state: "signed_out" };
  if (entry.report.status === "not_fetched")
    return previous.state === "signed_out" ? NEVER_READ : previous;
  // An expired login has no identity to read: it is known by its folder until the CLI refreshes it.
  const known =
    entry.email !== null && previous.email !== null && entry.email !== previous.email
      ? NEVER_READ
      : previous;
  if (entry.report.status !== "available")
    return {
      ...known,
      email: entry.email ?? known.email,
      state: entry.report.status === "error" ? "error" : "expired",
    };
  return {
    key: entry.key,
    email: entry.email ?? known.email,
    plan: capitalized(entry.report.planLabel),
    state: "ready",
    windows: toWindows(entry.report.windows),
    readAt: entry.readAt ? Date.parse(entry.readAt) : null,
  };
}

export interface UsageReaderDeps {
  host(): AlpaHost | null;
  store: AccountStore;
  /** Whether an account has a login, where that costs less to know than its usage. */
  signedIn(account: Account, previous: Reading): Promise<boolean>;
  onRead(account: Account, reading: Reading): void;
}

export interface ReadOptions {
  maxWaitMs: number;
  maxAgeMs: number;
}

/** Each reading of a Google account starts its CLI; a few at a time leave the machine alone. */
const PARALLEL_READS = 2;

export class UsageReader {
  /** Bumped by a sign-in: Paseo remembers for a minute which logins an environment has. */
  private readonly generations = new Map<string, number>();
  private readonly reading = new Map<string, Promise<Reading>>();
  private readonly lanes: Promise<unknown>[] = Array.from({ length: PARALLEL_READS }, () =>
    Promise.resolve(),
  );
  private nextLane = 0;

  constructor(private readonly deps: UsageReaderDeps) {}

  signedInAgain(accountId: string): void {
    this.generations.set(accountId, (this.generations.get(accountId) ?? 0) + 1);
    this.reading.delete(accountId);
  }

  isReading(accountId: string): boolean {
    return this.reading.has(accountId);
  }

  /** The account's usage, fresh when it comes within `maxWaitMs`; later, it is kept for next time. */
  async read(account: Account, options: ReadOptions): Promise<{ reading: Reading; late: boolean }> {
    let current = this.reading.get(account.id);
    if (!current) {
      const started = this.start(account, options.maxAgeMs);
      current = started;
      this.reading.set(account.id, started);
      void started
        .catch(() => undefined)
        .finally(() => {
          if (this.reading.get(account.id) === started) this.reading.delete(account.id);
        });
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(resolve, options.maxWaitMs, null);
    });
    const reading = await Promise.race([current, late]).finally(() => clearTimeout(timer));
    if (reading) return { reading, late: false };
    return { reading: (await this.deps.store.reading(account.id)) ?? NEVER_READ, late: true };
  }

  async readAll(
    accounts: readonly Account[],
    options: ReadOptions,
  ): Promise<{ readings: Map<string, Reading>; late: boolean }> {
    const results = await Promise.all(accounts.map((account) => this.read(account, options)));
    return {
      readings: new Map(accounts.map((account, index) => [account.id, results[index]!.reading])),
      late: results.some((result) => result.late),
    };
  }

  private start(account: Account, maxAgeMs: number): Promise<Reading> {
    if (account.kind !== "google") return this.fetch(account, maxAgeMs);
    const lane = this.nextLane++ % PARALLEL_READS;
    const run = this.lanes[lane]!.then(() => this.fetch(account, maxAgeMs));
    this.lanes[lane] = run.catch(() => undefined);
    return run;
  }

  private async fetch(account: Account, maxAgeMs: number): Promise<Reading> {
    const { store } = this.deps;
    if (store.uses.isClosed(account.id)) return (await store.reading(account.id)) ?? NEVER_READ;
    return store.uses.during(account.id, () => this.fetchNow(account, maxAgeMs));
  }

  private async fetchNow(account: Account, maxAgeMs: number): Promise<Reading> {
    const { host, store, signedIn, onRead } = this.deps;
    const previous = (await store.reading(account.id)) ?? NEVER_READ;
    const provider = KIND_PROVIDER[account.kind];
    let found: HostUsage | undefined = [];
    if (await signedIn(account, previous))
      found = await host()?.usage({
        provider,
        env: {
          ...accountEnv(account, store.folder(account.id)),
          ALPA_LOGIN: String(this.generations.get(account.id) ?? 0),
          // A signed-out agy asks for a sign-in instead of failing: never in a browser.
          ...(account.kind === "google" ? { AGY_CLI_NONINTERACTIVE_HEADLESS: "1" } : {}),
        },
        maxAgeMs,
      });
    const reading = mergeReading(previous, found ?? null, provider);
    await store.setReading(account.id, reading);
    onRead(account, reading);
    return reading;
  }
}
