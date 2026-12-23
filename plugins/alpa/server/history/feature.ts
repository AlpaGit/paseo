import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { findMessages } from "../../shared/history/contracts.js";
import { resolveHome } from "../accounts/store.js";
import { HistoryIndex } from "./history-index.js";
import { searchMessages } from "./messages.js";
import { HistoryStore } from "./store.js";
import { historyTools } from "./tools.js";

export function contributeHistory(server: PluginServerContext): PluginCleanup {
  const home = resolveHome(process.env);
  const index = new HistoryIndex(home);
  const tools = historyTools(home, index);
  const stopTools = server.addHook("agent.open.before", async ({ request }) => ({
    ...request,
    tools: [...request.tools, ...tools],
  }));
  server.handle(findMessages, async ({ query, steps }, { paseo, push, signal }) => {
    try {
      await HistoryStore.with(home, (store) =>
        searchMessages({
          history: index,
          store,
          paseo,
          query,
          part: steps ? "steps" : "said",
          signal,
          answer: push,
        }),
      );
    } catch (error) {
      // The user typed on: nobody waits for this answer.
      if (!signal.aborted) throw error;
    }
  });
  return async () => {
    await stopTools();
    await index.close();
  };
}
