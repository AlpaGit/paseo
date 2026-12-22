import { setTimeout } from "node:timers/promises";
import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  cliSchema,
  followImport,
  lookInA1pa,
  resumeTimer,
  startImport,
  stopImport,
  undoImport,
} from "../../shared/import/contracts.js";
import { accountStore, resolveHome } from "../accounts/store.js";
import { exportFromA1pa } from "./a1pa.js";
import type { ProviderEntry } from "./catalog.js";
import { prepareFirstMessage } from "./first-message.js";
import { findImportHost, importHost } from "./host.js";
import { Importer } from "./importer.js";
import { cliHomes } from "./sessions.js";

const CATALOG_WAIT_MS = 15_000;
const CATALOG_POLL_MS = 500;

function isLoading({ provider, status }: ProviderEntry): boolean {
  return status === "loading" && cliSchema.safeParse(provider).success;
}

interface SnapshotSource {
  providers: { snapshot(): Promise<{ entries: readonly ProviderEntry[] }> };
}

export function contributeImport(server: PluginServerContext): PluginCleanup {
  const { env } = process;
  const homes = cliHomes(env);
  const importer = new Importer({
    host: importHost,
    exportFromA1pa: (request) => exportFromA1pa(env, request),
    accounts: () => accountStore().accounts(),
    home: resolveHome(env),
    cliHomes: homes,
    now: Date.now,
  });
  const catalog = async (paseo: SnapshotSource) => (await paseo.providers.snapshot()).entries;
  /** The catalog once Paseo has read the CLIs' models, which it does after its start. */
  const readCatalog = async (paseo: SnapshotSource) => {
    const until = Date.now() + CATALOG_WAIT_MS;
    let entries = await catalog(paseo);
    while (Date.now() < until && entries.some(isLoading)) {
      await setTimeout(CATALOG_POLL_MS);
      entries = await catalog(paseo);
    }
    return entries;
  };

  // Set before the plugins start; absent only where a plugin runs without the daemon.
  const stopPreparing = findImportHost()?.beforeOpen((agentId) =>
    prepareFirstMessage(agentId, importHost(), homes),
  );

  server.handle(lookInA1pa, async (_input, { paseo }) => importer.look(await catalog(paseo)));
  server.handle(startImport, async ({ except }, { paseo }) => {
    if (except) await importer.start(except, await readCatalog(paseo));
    else await importer.goOn(await readCatalog(paseo));
    return {};
  });
  server.handle(stopImport, async () => {
    await importer.stop();
    return {};
  });
  server.handle(undoImport, async () => {
    await importer.undo();
    return {};
  });
  server.handle(resumeTimer, async ({ scheduleId }) => {
    await importHost().resumeSchedule(scheduleId);
    return {};
  });
  server.handle(followImport, (_input, { push, signal }) => {
    const stop = importer.follow((run) => void push(run));
    signal.addEventListener("abort", stop, { once: true });
  });

  return async () => {
    stopPreparing?.();
    await importer.stop();
  };
}
