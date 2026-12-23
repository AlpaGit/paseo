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
import { shareImporter } from "./for-tidy.js";
import { listChats } from "../rooms/chats.js";
import { importedRooms } from "../rooms/for-import.js";
import { findDatabase } from "../tidy/host.js";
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
    database: findDatabase,
    rooms: importedRooms,
    now: Date.now,
  });
  const stopSharing = shareImporter(importer);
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
  server.handle(startImport, async ({ except, files }, { paseo }) => {
    /** As its chats say it: a project's key is Paseo's own affair. */
    const projectKeyOf = async (agentIds: readonly string[]) => {
      const chats = await listChats(paseo);
      return agentIds.map((id) => chats.get(id)?.project?.key).find(Boolean) ?? null;
    };
    const models = await readCatalog(paseo);
    if (except) await importer.start({ except, files }, models, projectKeyOf);
    else await importer.goOn(models, projectKeyOf);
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
    stopSharing();
    await importer.stop();
  };
}
