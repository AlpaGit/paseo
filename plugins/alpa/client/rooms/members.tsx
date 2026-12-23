import {
  useAgent,
  usePaseo,
  useRpc,
  useTranslation,
  type PluginScreenProps,
} from "@getpaseo/plugin/client";
import { FlatList, Modal, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  changeMember,
  removeRoom,
  type Member,
  type MemberChange,
} from "../../shared/rooms/contracts.js";
import { TextButton } from "../decisions/button.js";
import { messages } from "./messages.js";
import { useStyles } from "./styles.js";

type Surface = Pick<PluginScreenProps, "theme" | "layout" | "navigation">;
type Change = (agentId: string, change: MemberChange["change"]) => Promise<void>;

const FOUND = 30;

export function useChangeMember(roomId: string): Change {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const change = useRpc(changeMember);
  return useCallback(
    async (agentId, kind) => {
      try {
        await change({ roomId, agentId, change: kind });
      } catch {
        toast.error(t("failed"));
      }
    },
    [change, roomId, t, toast],
  );
}

interface MembersProps extends Surface {
  roomId: string;
  members: readonly Member[];
  onRemoved(): void;
}

export type MembersPage = "members" | "add";

/** Who is in the room, and what the user can change of it. */
export function MembersDialog({
  page,
  onPage,
  ...props
}: MembersProps & { page: MembersPage | null; onPage(page: MembersPage | null): void }) {
  const { t } = useTranslation(messages);
  const isAdding = page === "add";
  const onOpenChange = useCallback((open: boolean) => (open ? undefined : onPage(null)), [onPage]);
  const add = useCallback(() => onPage("add"), [onPage]);
  const back = useCallback(() => onPage("members"), [onPage]);
  return (
    <Modal
      title={t(isAdding ? "add" : "membersTitle")}
      open={page !== null}
      onOpenChange={onOpenChange}
    >
      <Modal.Content scrollable={false}>
        {isAdding ? <AddChat {...props} onBack={back} /> : <MemberList {...props} onAdd={add} />}
      </Modal.Content>
    </Modal>
  );
}

function MemberList({
  roomId,
  members,
  onAdd,
  onRemoved,
  ...surface
}: MembersProps & { onAdd(): void }) {
  const { t } = useTranslation(messages);
  const { theme, layout } = surface;
  const styles = useStyles(theme, layout.compact);
  const change = useChangeMember(roomId);
  /** The member whose actions show: one at a time keeps the list a list. */
  const [openId, setOpenId] = useState<string | null>(null);
  const toggle = useCallback(
    (agentId: string) => setOpenId((current) => (current === agentId ? null : agentId)),
    [],
  );
  const { navigation } = surface;
  const renderItem = useCallback(
    ({ item }: { item: Member }) => (
      <MemberRow
        member={item}
        isOpen={item.agentId === openId}
        onToggle={toggle}
        onChange={change}
        theme={theme}
        layout={layout}
        navigation={navigation}
      />
    ),
    [change, layout, navigation, openId, theme, toggle],
  );
  const header = useMemo(
    () => <TextButton label={t("add")} theme={theme} compact={layout.compact} onPress={onAdd} />,
    [layout.compact, onAdd, t, theme],
  );
  const footer = useMemo(
    () => <RemoveRoom roomId={roomId} onRemoved={onRemoved} theme={theme} layout={layout} />,
    [layout, onRemoved, roomId, theme],
  );
  const empty = useMemo(
    () => (
      <View style={styles.member}>
        <Text style={styles.text}>{t("noMember")}</Text>
        <Text style={styles.muted}>{t("noMemberHint")}</Text>
      </View>
    ),
    [styles, t],
  );
  return (
    <FlatList
      style={styles.posts}
      data={members as Member[]}
      keyExtractor={memberKey}
      renderItem={renderItem}
      ListHeaderComponent={header}
      ListFooterComponent={footer}
      ListEmptyComponent={empty}
    />
  );
}

function memberKey({ agentId }: Member): string {
  return agentId;
}

function MemberRow({
  member,
  isOpen,
  onToggle,
  onChange,
  navigation,
  theme,
  layout,
}: Surface & {
  member: Member;
  isOpen: boolean;
  onToggle(agentId: string): void;
  onChange: Change;
}) {
  const { t } = useTranslation(messages);
  const styles = useStyles(theme, layout.compact);
  const { agentId, name, title, isConnected } = member;
  const status = useAgent(agentId, (agent) => agent.status);
  const toggle = useCallback(() => onToggle(agentId), [agentId, onToggle]);
  const open = useCallback(
    () => navigation?.openAgent({ agentId, focusHost: true }),
    [agentId, navigation],
  );
  const connect = useCallback(
    () => void onChange(agentId, isConnected ? "disconnect" : "connect"),
    [agentId, isConnected, onChange],
  );
  const takeOut = useCallback(() => void onChange(agentId, "remove"), [agentId, onChange]);
  const details = [
    `@${name}`,
    status === "running" ? t("working") : null,
    isConnected ? null : t("disconnected"),
  ];
  const button = { theme, compact: layout.compact };
  return (
    <View style={styles.member}>
      <Pressable accessibilityRole="button" aria-expanded={isOpen} onPress={toggle}>
        <Text numberOfLines={1} style={isConnected ? styles.text : styles.muted}>
          {title ?? t("untitled")}
        </Text>
        <Text numberOfLines={1} style={styles.muted}>
          {details.filter(Boolean).join(", ")}
        </Text>
      </Pressable>
      {isOpen ? (
        <View style={styles.actions}>
          <TextButton label={t("open")} onPress={open} {...button} />
          <TextButton
            label={t(isConnected ? "disconnect" : "connect")}
            onPress={connect}
            {...button}
          />
          <TextButton label={t("takeOut")} onPress={takeOut} {...button} />
        </View>
      ) : null}
    </View>
  );
}

function RemoveRoom({
  roomId,
  onRemoved,
  theme,
  layout,
}: Omit<Surface, "navigation"> & { roomId: string; onRemoved(): void }) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const styles = useStyles(theme, layout.compact);
  const remove = useRpc(removeRoom);
  const [isAsked, setIsAsked] = useState(false);
  const ask = useCallback(() => setIsAsked(true), []);
  const cancel = useCallback(() => setIsAsked(false), []);
  const confirm = useCallback(async () => {
    try {
      await remove({ roomId });
      onRemoved();
    } catch {
      toast.error(t("failed"));
    }
  }, [onRemoved, remove, roomId, t, toast]);
  const button = { theme, compact: layout.compact };
  if (!isAsked) return <TextButton label={t("removeRoom")} onPress={ask} {...button} />;
  return (
    <View style={styles.member}>
      <Text style={styles.text}>{t("removeRoomHint")}</Text>
      <View style={styles.actions}>
        <TextButton label={t("removeRoomConfirm")} onPress={confirm} {...button} />
        <TextButton label={t("cancel")} onPress={cancel} {...button} />
      </View>
    </View>
  );
}

interface FoundChat {
  id: string;
  title: string | null;
  projectName: string | null;
}

function AddChat({
  roomId,
  members,
  onBack,
  theme,
  layout,
}: Omit<MembersProps, "onRemoved"> & { onBack(): void }) {
  const { t } = useTranslation(messages);
  const styles = useStyles(theme, layout.compact);
  const paseo = usePaseo();
  const change = useChangeMember(roomId);
  const [query, setQuery] = useState("");
  const { data } = useQuery({
    queryKey: ["rooms.chats", query],
    queryFn: async () => {
      const page = await paseo.agents.list({
        page: { limit: FOUND },
        ...(query.trim() ? { filter: { query: query.trim() } } : {}),
      });
      return page.entries.map(
        ({ agent, project }): FoundChat => ({
          id: agent.id,
          title: agent.title,
          projectName: project?.projectName ?? null,
        }),
      );
    },
    placeholderData: (previous) => previous,
  });
  const found = data?.filter(({ id }) => !members.some(({ agentId }) => agentId === id));
  const add = useCallback(
    async (agentId: string) => {
      await change(agentId, "add");
      onBack();
    },
    [change, onBack],
  );
  const renderItem = useCallback(
    ({ item }: { item: FoundChat }) => (
      <ChatRow chat={item} onPick={add} theme={theme} layout={layout} />
    ),
    [add, layout, theme],
  );
  return (
    <View style={styles.room}>
      <View style={styles.form}>
        <Text style={styles.muted}>{t("addHint")}</Text>
        <View style={styles.write}>
          <TextInput
            accessibilityLabel={t("search")}
            placeholder={t("search")}
            placeholderTextColor={theme.colors.foregroundMuted}
            value={query}
            onChangeText={setQuery}
            style={styles.input}
          />
        </View>
      </View>
      {found?.length === 0 ? <Text style={styles.muted}>{t("noChat")}</Text> : null}
      <FlatList
        style={styles.posts}
        data={found}
        keyExtractor={chatKey}
        keyboardShouldPersistTaps="handled"
        renderItem={renderItem}
      />
      <TextButton label={t("back")} theme={theme} compact={layout.compact} onPress={onBack} />
    </View>
  );
}

function chatKey({ id }: FoundChat): string {
  return id;
}

function ChatRow({
  chat,
  onPick,
  theme,
  layout,
}: Omit<Surface, "navigation"> & { chat: FoundChat; onPick(agentId: string): void }) {
  const { t } = useTranslation(messages);
  const styles = useStyles(theme, layout.compact);
  const pick = useCallback(() => onPick(chat.id), [chat.id, onPick]);
  return (
    <Pressable accessibilityRole="button" onPress={pick} style={styles.member}>
      <Text numberOfLines={1} style={styles.text}>
        {chat.title ?? t("untitled")}
      </Text>
      {chat.projectName ? (
        <Text numberOfLines={1} style={styles.muted}>
          {chat.projectName}
        </Text>
      ) : null}
    </Pressable>
  );
}
