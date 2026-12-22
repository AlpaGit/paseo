import type { PluginCleanup } from "@getpaseo/plugin";
import {
  useComposer,
  useTranslation,
  type PluginChatFooterItemProps,
  type PluginClientContext,
  type PluginWorkspaceRowBadgeItemProps,
} from "@getpaseo/plugin/client";
import { Toggle, WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useCallback } from "react";
import { View } from "react-native";
import { AUTO_KEY, AUTO_ROW, autoRowSchema } from "../../shared/decisions/contracts.js";
import { DecisionCards, NextStep } from "./cards.js";
import { messages } from "./messages.js";
import { AutoDecisions, AutoRowView } from "./row.js";
import { createDecisionsScreen } from "./screen.js";
import { DecisionsSettings } from "./settings.js";
import { createDecisionsSource } from "./state.js";
import { useStyles } from "./styles.js";

const SCREEN = "decisions";
const ICON = "MessageCircleQuestionMark";

export function contributeDecisions(client: PluginClientContext): PluginCleanup {
  const source = createDecisionsSource();

  function ChatDecisions({ agentId, theme, layout }: PluginChatFooterItemProps) {
    const chat = source.useChat(agentId);
    const styles = useStyles(theme, layout.compact);
    if (!chat) return null;
    return (
      <View style={styles.footer}>
        {chat.automatic.map((row) => (
          <AutoDecisions key={row.id} row={row} agentId={agentId} theme={theme} layout={layout} />
        ))}
        <DecisionCards chat={chat} source={source} theme={theme} layout={layout} />
        <NextStep chat={chat} theme={theme} layout={layout} />
      </View>
    );
  }

  function WaitingBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
    const { t } = useTranslation(messages);
    const total = source.useWorkspaceCount(workspaceId);
    if (total === 0) return null;
    return (
      <WorkspaceRowBadge
        icon={ICON}
        label={String(total)}
        tone="warning"
        accessibilityLabel={t("waitingCount", { total })}
      />
    );
  }

  /** Shown only while it is on: whoever writes here sees that the agent decides, and stops it. */
  function AutoToggle() {
    const { t } = useTranslation(messages);
    const composer = useComposer();
    const everywhere = source.useAuto();
    const chosen = composer.agent.metadata[AUTO_KEY];
    const setAuto = useCallback(
      ({ value }: { value: boolean }) => composer.setMetadata({ [AUTO_KEY]: value }),
      [composer],
    );
    const auto = typeof chosen === "boolean" ? chosen : everywhere;
    if (!auto) return null;
    return <Toggle title={t("autoComposer")} icon="ListChecks" value onValueChange={setAuto} />;
  }

  const removers = [
    source.start(client),
    client.addChatFooterItem({ id: "decisions", Component: ChatDecisions }),
    client.addTimelineRenderer({ ...AUTO_ROW, schema: autoRowSchema, Component: AutoRowView }),
    client.addWorkspaceRowBadgeItem({
      id: "decisions",
      title: messages.message("title"),
      icon: ICON,
      Component: WaitingBadge,
    }),
    client.addComposerItem({ id: "decisions-auto", Component: AutoToggle }),
    client.addScreen({
      id: SCREEN,
      title: messages.message("title"),
      Component: createDecisionsScreen(source),
    }),
    client.addSettingsScreen({
      id: SCREEN,
      title: messages.message("title"),
      icon: ICON,
      Component: DecisionsSettings,
    }),
    client.addCommandCenterItem({
      id: "decisions",
      title: messages.message("commandWaiting"),
      icon: ICON,
      keywords: ["decision", "décision", "question", "ask", "waiting", "attente"],
      context: "global",
      onSelect: ({ openScreen }) => openScreen({ screenId: SCREEN }),
    }),
    client.addCommandCenterItem({
      id: "decisions-auto",
      title: messages.message("commandAuto"),
      icon: "ListChecks",
      keywords: ["decision", "décision", "auto", "recommend", "recommandation"],
      context: "agent",
      onSelect: ({ openScreen, agent }) =>
        openScreen({ screenId: SCREEN, params: { agentId: agent.id } }),
    }),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
