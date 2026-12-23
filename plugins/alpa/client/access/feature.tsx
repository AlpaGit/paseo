import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { messages } from "./messages.js";
import { AccessScreen } from "./screen.js";

const SCREEN = "access";

export function contributeAccess(client: PluginClientContext): PluginCleanup {
  const removers = [
    client.addSettingsScreen({
      id: SCREEN,
      title: messages.message("title"),
      icon: "ShieldOff",
      Component: AccessScreen,
    }),
    client.addCommandCenterItem({
      id: "access",
      title: messages.message("commandTitle"),
      icon: "ShieldOff",
      keywords: ["access", "permission", "approval", "bypass", "mode", "accord"],
      context: "global",
      onSelect: ({ openSettings }) => openSettings(SCREEN),
    }),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
