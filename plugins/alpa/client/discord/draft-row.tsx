import { useRpc, useTranslation, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { answerDraft, type Draft, type DraftAnswer } from "../../shared/discord/contracts.js";
import { Button, TextButton } from "../decisions/button.js";
import { messages } from "./messages.js";
import { useAllowedChats, useRefreshAllowedChats, useRemoveAllowedChat } from "./queries.js";

/** A message in the user's name, whole, with who gets it: to accept, or already sent. */
export function DraftRowView({ item, agentId, theme, layout }: PluginTimelineItemProps<Draft>) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const answer = useRpc(answerDraft);
  const [isAnswering, setIsAnswering] = useState(false);
  const { id, channelId, recipient, replyTo, content, state } = item.data;
  const isWaiting = state === "waiting";
  const refresh = useRefreshAllowedChats();
  const remove = useRemoveAllowedChat();
  const allowed = useAllowedChats(!isWaiting);
  const canSend = allowed.data?.chats.some((chat) => chat.agentId === agentId) ?? false;
  const styles = useMemo(() => {
    const text = { color: theme.colors.foreground, fontSize: theme.fontSize?.base ?? 14 };
    return StyleSheet.create({
      card: { gap: 12, paddingVertical: 8 },
      head: { gap: 4 },
      text,
      muted: { ...text, color: theme.colors.foregroundMuted },
      content: {
        ...text,
        padding: 12,
        borderRadius: 10,
        backgroundColor: theme.colors.surface2,
      },
      actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12 },
    });
  }, [theme]);
  const attempt = useCallback(
    async (task: () => Promise<void>) => {
      setIsAnswering(true);
      try {
        await task();
      } catch {
        toast.error(t("draftFailed"));
      } finally {
        setIsAnswering(false);
      }
    },
    [t, toast],
  );
  const reply = useCallback(
    (choice: DraftAnswer["answer"]) =>
      attempt(async () => {
        const { outcome } = await answer({ agentId, id, answer: choice });
        if (outcome === "closed") toast.error(t("draftClosed"));
        if (outcome === "gone") toast.show(t("draftGone"), { variant: "warning" });
        await refresh();
      }),
    [agentId, answer, attempt, id, refresh, t, toast],
  );
  const send = useCallback(() => void reply("send"), [reply]);
  const always = useCallback(() => void reply("always"), [reply]);
  const refuse = useCallback(() => void reply("refuse"), [reply]);
  const askAgain = useCallback(
    () => void attempt(() => remove(agentId)),
    [agentId, attempt, remove],
  );
  const button = { theme, compact: layout.compact, disabled: isAnswering };
  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <Text style={styles.muted}>{t(`draft_${state}`)}</Text>
        <Text selectable style={styles.text}>
          {recipient ? t("draftTo", { recipient }) : t("draftToUnknown")}
        </Text>
        <Text selectable style={styles.muted}>
          {t("draftChannel", { channelId })}
          {replyTo ? `, ${t("draftReply", { replyTo })}` : ""}
        </Text>
      </View>
      <Text selectable style={styles.content}>
        {content}
      </Text>
      {isWaiting ? (
        <View style={styles.actions}>
          <Button label={t("draftSend")} primary onPress={send} {...button} />
          <Button label={t("draftAlways")} onPress={always} {...button} />
          <TextButton label={t("draftRefuse")} onPress={refuse} {...button} />
        </View>
      ) : null}
      {!isWaiting && canSend ? (
        <View style={styles.actions}>
          <TextButton label={t("askAgainHere")} onPress={askAgain} {...button} />
        </View>
      ) : null}
    </View>
  );
}
