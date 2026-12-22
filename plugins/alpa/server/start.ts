import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { daemonStarted } from "../shared/start.js";

type Paseo = PluginHandlerContext["paseo"];

const waiting = new Set<(paseo: Paseo) => void>();

/**
 * Runs once the daemon can take messages. Paseo hands its API to hooks and handlers only, and
 * nothing may call one for hours after a restart. Returns how to stop waiting.
 */
export function whenDaemonStarts(run: (paseo: Paseo) => void): () => void {
  waiting.add(run);
  return () => waiting.delete(run);
}

/** The daemon's call is in packages/server/src/server/plugins/builtin/alpa-host.ts. */
export function contributeStart(server: PluginServerContext): () => void {
  server.handle(daemonStarted, async (_input, { paseo }) => {
    for (const run of waiting) run(paseo);
    return {};
  });
  return () => {};
}
