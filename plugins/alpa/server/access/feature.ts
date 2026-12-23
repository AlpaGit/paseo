import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { accessSettings } from "../../shared/access/contracts.js";
import { setFullByDefault } from "./host.js";
import { acceptOwnPlan } from "./plan.js";

export function contributeAccess(server: PluginServerContext): PluginCleanup {
  const settings = server.registerSettings(accessSettings);
  let full = false;
  const apply = (state: Awaited<ReturnType<typeof settings.read>>) => {
    full = state.status === "ready" && state.values.full;
    setFullByDefault(full);
  };
  settings
    .read()
    .then(apply)
    .catch((error: unknown) => console.warn("[access] settings", error));
  const stop = settings.subscribe(apply);

  server.addHook("agent.permission.before", async (asked, { paseo }) => {
    if (!full) return;
    // Paseo waits for this hook before it holds the request, which only then takes an answer.
    void acceptOwnPlan(paseo, asked).catch((error: unknown) =>
      console.warn("[access] plan", error),
    );
  });

  return () => {
    stop();
    setFullByDefault(false);
  };
}
