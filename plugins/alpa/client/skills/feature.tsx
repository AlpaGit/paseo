import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { messages } from "./messages.js";
import { ChatSkillsScreen, SkillsSettings } from "./screen.js";

const SCREEN = "skills";
const ICON = "GraduationCap";

export function contributeSkills(client: PluginClientContext): PluginCleanup {
  const removers = [
    client.addSettingsScreen({
      id: SCREEN,
      title: messages.message("title"),
      icon: ICON,
      Component: SkillsSettings,
    }),
    client.addScreen({
      id: SCREEN,
      title: messages.message("chatTitle"),
      Component: ChatSkillsScreen,
    }),
    client.addCommandCenterItem({
      id: "skills",
      title: messages.message("title"),
      icon: ICON,
      keywords: ["skill", "instructions", "consignes", "rules", "règles"],
      context: "global",
      onSelect: ({ openSettings }) => openSettings(SCREEN),
    }),
    client.addCommandCenterItem({
      id: "skills-chat",
      title: messages.message("commandChat"),
      icon: ICON,
      keywords: ["skill", "instructions", "consignes", "hardcutover", "production"],
      context: "agent",
      onSelect: ({ openScreen, agent }) =>
        openScreen({ screenId: SCREEN, params: { agentId: agent.id } }),
    }),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
