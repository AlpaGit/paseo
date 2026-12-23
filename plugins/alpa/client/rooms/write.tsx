import { useRpc, useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import { TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useState } from "react";
import { Pressable, Text, View, type TextInputProps } from "react-native";
import { MAX_POST_CHARS, postInRoom, type Member } from "../../shared/rooms/contracts.js";
import { Button } from "../decisions/button.js";
import { messages } from "./messages.js";
import { nameBeingWritten } from "./state.js";
import { useStyles } from "./styles.js";

type Surface = Pick<PluginScreenProps, "theme" | "layout">;
type KeyPress = Parameters<NonNullable<TextInputProps["onKeyPress"]>>[0];

const MOST_NAMES = 5;

/** The user's own words in the room. Their text stays in the field until the host has it. */
export function Write({
  roomId,
  members,
  theme,
  layout,
}: Surface & { roomId: string; members: readonly Member[] }) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const styles = useStyles(theme, layout.compact);
  const post = useRpc(postInRoom);
  const [text, setText] = useState("");
  const [isSending, setIsSending] = useState(false);
  const words = text.trim();
  const canSend = words !== "" && !isSending;
  const send = useCallback(async () => {
    if (!canSend) return;
    setIsSending(true);
    try {
      const { unreached } = await post({ roomId, text: words });
      setText("");
      if (unreached.length > 0) {
        const names = unreached.map((name) => `@${name}`).join(", ");
        toast.show(t("unreached", { names }), { variant: "warning" });
      }
    } catch {
      toast.error(t("failed"));
    }
    setIsSending(false);
  }, [canSend, post, roomId, t, toast, words]);
  const onKeyPress = useMemo(() => {
    // A phone's return key adds a line; its button sends.
    if (layout.compact) return undefined;
    return (event: KeyPress) => {
      const { key, shiftKey } = event.nativeEvent as { key: string; shiftKey?: boolean };
      if (key !== "Enter" || shiftKey) return;
      event.preventDefault();
      void send();
    };
  }, [layout.compact, send]);
  const started = nameBeingWritten(text);
  const named =
    started === null
      ? []
      : members.filter((member) => member.isConnected && `-${member.name}`.includes(`-${started}`));
  const complete = useCallback(
    (name: string) =>
      setText((current) => `${current.slice(0, current.lastIndexOf("@"))}@${name} `),
    [],
  );
  return (
    <View style={styles.foot}>
      {named.length > 0 ? (
        <View style={styles.names}>
          {named.slice(0, MOST_NAMES).map(({ agentId, name }) => (
            <Name key={agentId} name={name} onPick={complete} theme={theme} layout={layout} />
          ))}
        </View>
      ) : null}
      <View style={styles.write}>
        <TextInput
          multiline
          accessibilityLabel={t("write")}
          placeholder={t(layout.compact ? "write" : "writePlaceholder")}
          placeholderTextColor={theme.colors.foregroundMuted}
          maxLength={MAX_POST_CHARS}
          value={text}
          onChangeText={setText}
          onKeyPress={onKeyPress}
          style={styles.input}
        />
        <Button
          primary
          label={t("send")}
          theme={theme}
          compact={layout.compact}
          disabled={!canSend}
          onPress={send}
        />
      </View>
    </View>
  );
}

function Name({
  name,
  onPick,
  theme,
  layout,
}: Surface & { name: string; onPick(name: string): void }) {
  const styles = useStyles(theme, layout.compact);
  const pick = useCallback(() => onPick(name), [name, onPick]);
  return (
    <Pressable accessibilityRole="button" onPress={pick} style={styles.name}>
      <Text style={styles.text}>@{name}</Text>
    </Pressable>
  );
}
