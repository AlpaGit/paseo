import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { SWITCH_ROW, switchRowSchema } from "../../shared/accounts/contracts.js";
import { createAccountControl } from "./control.js";
import { messages } from "./messages.js";
import { SwitchRowView } from "./row.js";
import { AccountsScreen } from "./screen.js";

const SCREEN = "accounts";

export function contributeAccounts(client: PluginClientContext): PluginCleanup {
  const removers = [
    client.addSettingsScreen({
      id: SCREEN,
      title: messages.message("title"),
      icon: "CircleUser",
      Component: AccountsScreen,
    }),
    client.addCommandCenterItem({
      id: "accounts",
      title: messages.message("commandTitle"),
      icon: "CircleUser",
      keywords: ["account", "compte", "login", "claude", "codex", "chatgpt", "usage"],
      context: "global",
      onSelect: ({ openSettings }) => openSettings(SCREEN),
    }),
    client.addComposerItem({
      id: "account",
      Component: createAccountControl(() => client.openSettings(SCREEN)),
    }),
    client.addTimelineRenderer({
      ...SWITCH_ROW,
      schema: switchRowSchema,
      Component: SwitchRowView,
    }),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
