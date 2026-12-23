import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  followImport,
  lookInA1pa,
  resumeTimer,
  startImport,
  stopImport,
  undoImport,
} from "../../shared/import/contracts.js";
import { accountStore, resolveHome } from "../accounts/store.js";
import { exportFromA1pa } from "./a1pa.js";
import { prepareFirstMessage } from "./first-message.js";
import { refuseWhileReturning } from "../switch/gate.js";
import { shareImporter } from "./for-tidy.js";
import { importedRooms } from "../rooms/for-import.js";
import { findDatabase } from "../tidy/host.js";
import { findImportHost, importHost } from "./host.js";
import { Importer } from "./importer.js";
import { catalogOf, projectKeyOf, readCatalog } from "./paseo.js";
import { cliHomes } from "./sessions.js";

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
  // Set before the plugins start; absent only where a plugin runs without the daemon.
  const stopPreparing = findImportHost()?.beforeOpen(async (agentId) => {
    refuseWhileReturning(agentId);
    await prepareFirstMessage(agentId, importHost(), homes);
  });

  server.handle(lookInA1pa, async (_input, { paseo }) => importer.look(await catalogOf(paseo)));
  server.handle(startImport, async ({ except, files }, { paseo }) => {
    const models = await readCatalog(paseo);
    if (except) await importer.start({ except, files }, models, projectKeyOf(paseo));
    else await importer.goOn(models, projectKeyOf(paseo));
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
