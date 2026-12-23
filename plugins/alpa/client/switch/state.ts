import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { useSyncExternalStore } from "react";
import { followSwitch, type SwitchState } from "../../shared/switch/contracts.js";

/** Where the move stands, asked for once per app: nothing comes while nothing moves. */
export function createSwitchSource() {
  const listeners = new Set<() => void>();
  let state: SwitchState | null = null;
  const read = () => state;
  const listen = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  return {
    start(client: PluginClientContext): PluginCleanup {
      const subscription = client.subscribe(followSwitch, {}, (next) => {
        state = next;
        for (const listener of listeners) listener();
      });
      // A user without the right to run plugins sees no move; nothing else depends on it.
      subscription.ready.catch((error: unknown) => console.warn("[switch]", error));
      return subscription;
    },
    useSwitch: () => useSyncExternalStore(listen, read),
  };
}
export type SwitchSource = ReturnType<typeof createSwitchSource>;

export function isUnderWay({ stage, seen }: SwitchState): boolean {
  return stage === "done" ? !seen : stage !== "idle";
}
