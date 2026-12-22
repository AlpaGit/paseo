import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { resolveHome } from "../accounts/store.js";
import { historyTools } from "./tools.js";

export function contributeHistory(server: PluginServerContext): PluginCleanup {
  const tools = historyTools(resolveHome(process.env));
  return server.addHook("agent.open.before", async ({ request }) => ({
    ...request,
    tools: [...request.tools, ...tools],
  }));
}
