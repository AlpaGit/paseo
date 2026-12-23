import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { lookAtTidy, restoreChat, tidySettings } from "../../shared/tidy/contracts.js";
import { resolveHome } from "../accounts/store.js";
import { forgetImages } from "../images/for-tidy.js";
import { whenImportEnds } from "../import/for-tidy.js";
import { cliHomes } from "../import/sessions.js";
import { isSwitchUnseen } from "../switch/for-tidy.js";
import { whenDaemonStarts } from "../start.js";
import { tidyHost } from "./host.js";
import { TidyRuntime } from "./runtime.js";
import { TidyStore } from "./store.js";

export function contributeTidy(server: PluginServerContext): PluginCleanup {
  const { env } = process;
  const settings = server.registerSettings(tidySettings);
  const home = resolveHome(env);
  const runtime = new TidyRuntime({
    host: tidyHost,
    store: new TidyStore(home),
    home,
    cliHomes: cliHomes(env),
    readDeleteAfter: async () => {
      const state = await settings.read();
      // Settings that do not read delete nothing.
      return state.status === "ready" ? state.values.deleteAfterDays : 0;
    },
    forgetImages,
    isHeld: isSwitchUnseen,
    now: Date.now,
  });

  const stopSettings = settings.subscribe(() => runtime.settingsChanged());
  const stopWaiting = whenDaemonStarts(() => runtime.started());
  const stopFollowing = whenImportEnds(() => runtime.touched());

  server.addHook("agent.open.before", async ({ request }) => {
    if (request.reason === "import") await runtime.openedForeign(request.agentId);
  });
  server.addHook("agent.create.after", async () => runtime.touched());
  server.addHook("agent.turn.after", async () => runtime.touched());
  server.addHook("agent.archive.after", () => runtime.archived());
  server.handle(lookAtTidy, () => runtime.look());
  server.handle(restoreChat, async ({ agentId }) => {
    await runtime.restore(agentId);
    return {};
  });

  return async () => {
    stopWaiting();
    stopFollowing();
    void stopSettings();
    await runtime.stop();
  };
}
