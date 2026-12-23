import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { messages } from "./messages.js";
import { TidyScreen } from "./screen.js";

const SCREEN = "tidy";
const ICON = "Archive";

export function contributeTidy(client: PluginClientContext): PluginCleanup {
  const removers = [
    client.addSettingsScreen({
      id: SCREEN,
      title: messages.message("title"),
      icon: ICON,
      Component: TidyScreen,
    }),
    client.addCommandCenterItem({
      id: "tidy",
      title: messages.message("commandTitle"),
      icon: ICON,
      keywords: [
        "archive",
        "delete",
        "clean",
        "disk",
        "ranger",
        "supprimer",
        "corbeille",
        "disque",
      ],
      context: "global",
      onSelect: ({ openSettings }) => openSettings(SCREEN),
    }),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
