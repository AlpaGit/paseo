import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { DRAFT_ROW, draftSchema } from "../../shared/discord/contracts.js";
import { DraftRowView } from "./draft-row.js";
import { messages } from "./messages.js";
import { DiscordScreen } from "./screen.js";

const SCREEN = "discord";

export function contributeDiscord(client: PluginClientContext): PluginCleanup {
  const removers = [
    client.addSettingsScreen({
      id: SCREEN,
      title: messages.message("title"),
      icon: "MessageCircle",
      Component: DiscordScreen,
    }),
    client.addCommandCenterItem({
      id: "discord",
      title: messages.message("commandTitle"),
      icon: "MessageCircle",
      keywords: ["discord", "messages"],
      context: "global",
      onSelect: ({ openSettings }) => openSettings(SCREEN),
    }),
    client.addTimelineRenderer({ ...DRAFT_ROW, schema: draftSchema, Component: DraftRowView }),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
