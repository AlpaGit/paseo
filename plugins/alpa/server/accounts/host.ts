/**
 * The daemon services this in-process plugin uses that Paseo's plugin API does not offer. The
 * other side is packages/server/src/server/plugins/builtin/alpa-host.ts.
 */
const HOST = Symbol.for("paseo.fork.alpa");

export interface HostUsageWindow {
  id: string;
  label: string;
  usedPct?: number | null;
  resetsAt?: string | null;
  durationSeconds?: number;
}

export type HostUsageReport =
  | { status: "available"; planLabel?: string; windows: HostUsageWindow[] }
  | { status: "unavailable" }
  | { status: "error" }
  | { status: "not_fetched" };

/** Empty when the environment has no login; `null` when Paseo cannot tell. */
export type HostUsage =
  | {
      sourceId: string;
      key: string;
      email: string | null;
      readAt: string | null;
      report: HostUsageReport;
    }[]
  | null;

export interface HostLaunch {
  command: string;
  args: readonly string[];
  env: Readonly<Record<string, string>>;
}

export interface AlpaHost {
  /**
   * Reads a login's usage through Paseo's own usage sources: their cache, backoff and live updates.
   * `maxAgeMs` is for a source Paseo never reads by itself, Google's.
   */
  usage(target: {
    provider: string;
    env: Record<string, string>;
    maxAgeMs: number;
  }): Promise<HostUsage>;
  /** What Paseo starts for a provider, once found on this machine. */
  launch(provider: string): Promise<HostLaunch | null>;
  /** One of this plugin's own RPCs, those of its settings included. */
  call(method: string, input: unknown): Promise<unknown>;
}

export function alpaHost(): AlpaHost | null {
  return ((globalThis as Record<symbol, unknown>)[HOST] as AlpaHost | undefined) ?? null;
}
