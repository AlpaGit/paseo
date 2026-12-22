import {
  useAgent,
  useRpc,
  useTranslation,
  useWorkspace,
  useWorkspaces,
} from "@getpaseo/plugin/client";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import {
  ScrollView,
  SettingsCard,
  SettingsSection,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { setChatAuto } from "../../shared/decisions/contracts.js";
import { TextButton } from "./button.js";
import { DecisionCards, useChatAuto } from "./cards.js";
import { messages } from "./messages.js";
import { openCount, type DecisionsSource } from "./state.js";
import { useStyles } from "./styles.js";

type SurfaceProps = Pick<PluginScreenProps, "theme" | "layout" | "navigation">;

export function createDecisionsScreen(source: DecisionsSource) {
  /** Every decision that waits on this host, answered here or in its chat. */
  return function DecisionsScreen({ params, host, ...surface }: PluginScreenProps) {
    const { t } = useTranslation(messages);
    const { theme, layout } = surface;
    const styles = useStyles(theme, layout.compact);
    const { agentId } = params;
    const asking = source.useChats().filter((chat) => openCount(chat) > 0 || chat.unsent);
    // Approvals and the CLIs' own questions, which only their chat can answer.
    const elsewhere = useWorkspaces({
      hosts: [host.id],
      where: (workspace) => workspace.indicator === "needs_input",
    });
    if (agentId)
      return (
        <ScrollView style={styles.screen} contentContainerStyle={styles.screenBody}>
          <ChatAuto agentId={agentId} source={source} />
        </ScrollView>
      );
    return (
      <ScrollView style={styles.screen} contentContainerStyle={styles.screenBody}>
        {asking.map((chat) => (
          <View key={chat.agentId} style={styles.chat}>
            <ChatHead agentId={chat.agentId} {...surface} />
            <DecisionCards chat={chat} source={source} theme={theme} layout={layout} />
          </View>
        ))}
        {elsewhere.map(({ id }) => (
          <HeldWorkspace key={id} workspaceId={id} {...surface} />
        ))}
        {asking.length + elsewhere.length === 0 ? (
          <View style={styles.empty}>
            <Text style={styles.text}>{t("empty")}</Text>
            <Text style={styles.muted}>{t("emptyHint")}</Text>
          </View>
        ) : null}
      </ScrollView>
    );
  };
}

function ChatHead({ agentId, navigation, ...surface }: SurfaceProps & { agentId: string }) {
  const title = useAgent(agentId, (agent) => agent.title);
  const open = useCallback(
    () => navigation?.openAgent({ agentId, focusHost: true }),
    [agentId, navigation],
  );
  return <Head title={title} onOpen={open} {...surface} />;
}

function HeldWorkspace({
  workspaceId,
  navigation,
  ...surface
}: SurfaceProps & { workspaceId: string }) {
  const { t } = useTranslation(messages);
  const styles = useStyles(surface.theme, surface.layout.compact);
  const title = useWorkspace(workspaceId, (workspace) => workspace.title ?? workspace.name);
  const open = useCallback(
    () => navigation?.openWorkspace({ workspaceId, focusHost: true }),
    [navigation, workspaceId],
  );
  return (
    <View style={styles.chat}>
      <Head title={title} onOpen={open} {...surface} />
      <Text style={styles.muted}>{t("inChat")}</Text>
    </View>
  );
}

function Head({
  title,
  theme,
  layout,
  onOpen,
}: Omit<SurfaceProps, "navigation"> & { title: string | null; onOpen(): void }) {
  const { t } = useTranslation(messages);
  const styles = useStyles(theme, layout.compact);
  return (
    <View style={styles.chatHead}>
      <Text numberOfLines={1} style={styles.chatTitle}>
        {title ?? t("untitled")}
      </Text>
      <TextButton label={t("open")} theme={theme} compact={layout.compact} onPress={onOpen} />
    </View>
  );
}

function ChatAuto({ agentId, source }: { agentId: string; source: DecisionsSource }) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const title = useAgent(agentId, (agent) => agent.title);
  const auto = useChatAuto(agentId, source);
  const setAuto = useRpc(setChatAuto);
  const [saving, setSaving] = useState(false);
  const change = useCallback(
    async (on: boolean) => {
      setSaving(true);
      try {
        await setAuto({ agentId, on });
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error));
      }
      setSaving(false);
    },
    [agentId, setAuto, toast],
  );
  return (
    <SettingsSection title={title ?? t("untitled")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("autoChat")}
          hint={t("autoHint")}
          value={auto}
          disabled={saving}
          onValueChange={change}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
