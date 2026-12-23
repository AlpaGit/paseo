import type { UsageScope } from "@getpaseo/plugin/server/usage";
import type { UsageReportEntry } from "@getpaseo/protocol/messages";
import type { TargetUsageReport } from "../usage-sources/index.js";

/**
 * Our fork's one seam for `plugins/alpa`, which runs in this process: the usage of a login that no
 * provider entry names. The other side is plugins/alpa/server/accounts/host.ts. See FORK.md.
 */
const HOST = Symbol.for("paseo.fork.alpa");
/** Past the 20-second fetch deadline. */
const RESOLVE_LIMIT_MS = 25_000;

type SessionScope = Extract<UsageScope, { kind: "session" }>;

interface AlpaHostDeps {
  isUsageEnabled(): boolean;
  resolveScope(target: { provider: string }): Promise<SessionScope | null>;
  resolveReports(
    scopes: readonly SessionScope[],
    options: { maxWaitMs: number },
  ): Promise<TargetUsageReport[][]>;
  /** Fetches known reports now, those of a source read only on demand included. */
  fetchReports(reportIds: string[]): Promise<UsageReportEntry[]>;
  invoke(pluginId: string, method: string, input: unknown): Promise<unknown>;
}

interface UsageTarget {
  provider: string;
  env: Record<string, string>;
  /** For a source Paseo never reads by itself: read it again when its report is older than this. */
  maxAgeMs: number;
}

function describe(entry: UsageReportEntry) {
  const last = entry.lastSuccessful;
  return {
    sourceId: entry.sourceId,
    key: entry.id,
    email: entry.account.label ?? null,
    // A failed refresh keeps the last numbers rather than hiding them.
    readAt: last?.fetchedAt ?? entry.successfulAt ?? entry.fetchedAt,
    report: last?.report ?? entry.report,
  };
}

function isDue(entry: UsageReportEntry, maxAgeMs: number): boolean {
  if (entry.refresh !== "manual" && entry.report.status !== "not_fetched") return false;
  return (
    entry.report.status === "not_fetched" || Date.now() - Date.parse(entry.fetchedAt) > maxAgeMs
  );
}

export function exposeAlpaHost(deps: AlpaHostDeps): void {
  const usage = async ({ provider, env, maxAgeMs }: UsageTarget) => {
    if (!deps.isUsageEnabled()) return null;
    const base = await deps.resolveScope({ provider });
    if (!base) return null;
    const scope: SessionScope = {
      ...base,
      env: { ...base.env, ...env },
      ...(base.launch ? { launch: { ...base.launch, env: { ...base.launch.env, ...env } } } : {}),
    };
    const [reports = []] = await deps.resolveReports([scope], { maxWaitMs: RESOLVE_LIMIT_MS });
    // The source a provider owns has its name; the others were only asked in passing.
    const own = reports.find((report) => sourceOf(report) === provider);
    if (own?.status !== "ready") return own ? null : [];
    if (!isDue(own.entry, maxAgeMs)) return [describe(own.entry)];
    return (await deps.fetchReports([own.id])).map(describe);
  };
  const launch = async (provider: string) =>
    (await deps.resolveScope({ provider }))?.launch ?? null;
  const call = (method: string, input: unknown) => deps.invoke("alpa", method, input);
  Reflect.set(globalThis, HOST, { usage, launch, call });
}

function sourceOf(report: TargetUsageReport): string {
  return report.status === "ready" ? report.entry.sourceId : report.sourceId;
}

/** Tells `plugins/alpa` the daemon takes messages: what a stop left waiting goes on without a client. */
export async function startAlpa(
  plugins: { invokePluginRpc(pluginId: string, method: string, input: unknown): Promise<unknown> },
  onError: (error: unknown) => void,
): Promise<void> {
  await plugins.invokePluginRpc("alpa", "daemon.started", {}).catch(onError);
}
