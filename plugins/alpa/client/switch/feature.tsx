import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { useTranslation } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useCallback } from "react";
import { createDraft } from "./draft.js";
import { messages } from "./messages.js";
import { createSwitchScreen } from "./screen.js";
import { createSwitchSource, isUnderWay } from "./state.js";

const SCREEN = "switch";
const ICON = "ArrowRightLeft";

export function contributeSwitch(client: PluginClientContext): PluginCleanup {
  const source = createSwitchSource();

  /** While it moves, and until its end was seen: the user may be anywhere by then. */
  function SwitchRow() {
    const { t } = useTranslation(messages);
    const state = source.useSwitch();
    const open = useCallback(() => client.openSettings(SCREEN), []);
    if (!state || !isUnderWay(state)) return null;
    return <SidebarRow icon={ICON} label={t(`row_${state.stage}`)} onPress={open} />;
  }

  const removers = [
    source.start(client),
    client.addSettingsScreen({
      id: SCREEN,
      title: messages.message("title"),
      icon: ICON,
      Component: createSwitchScreen(source),
    }),
    client.addSidebarHeaderItem({
      id: SCREEN,
      title: messages.message("title"),
      Component: SwitchRow,
    }),
    client.addComposerItem({ id: "switch-draft", Component: createDraft(source) }),
    client.addCommandCenterItem({
      id: SCREEN,
      title: messages.message("title"),
      icon: ICON,
      keywords: ["a1pa", "switch", "move", "passer", "bascule", "migration"],
      context: "global",
      onSelect: ({ openSettings }) => openSettings(SCREEN),
    }),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
