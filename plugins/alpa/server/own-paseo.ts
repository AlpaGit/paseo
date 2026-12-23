import type { PluginServerContext } from "@getpaseo/plugin/server";

/**
 * Gives every RPC the plugin's own Paseo API. The one a call comes with acts for its caller and
 * closes with it, while what a click starts here goes on after: a delivery, a review, a wait. Every
 * RPC of this plugin asks for `daemon.manage`, so its caller could do all this already.
 */
export function withOwnPaseo(server: PluginServerContext): PluginServerContext {
  type Handle = (contract: unknown, handler: (input: unknown, context: object) => unknown) => void;
  const register = server.handle.bind(server) as Handle;
  const handle: Handle = (contract, handler) =>
    register(contract, (input, context) => handler(input, { ...context, paseo: server.paseo }));
  return { ...server, handle: handle as PluginServerContext["handle"] };
}
