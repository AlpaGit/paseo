import {
  useRpc,
  useSubscription,
  useTranslation,
  type PluginScreenProps,
} from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useReducer, useState } from "react";
import { Text, View } from "react-native";
import { olderPosts, watchRoom, type RoomSummary } from "../../shared/rooms/contracts.js";
import { Button, TextButton } from "../decisions/button.js";
import { MembersDialog, useChangeMember, type MembersPage } from "./members.js";
import { messages } from "./messages.js";
import { Posts } from "./posts.js";
import { EMPTY_ROOM, roomReducer, type RoomView } from "./state.js";
import { useStyles } from "./styles.js";
import { Write } from "./write.js";

type Surface = Pick<PluginScreenProps, "theme" | "layout" | "navigation">;

/** One room: what was said, who is in it, and the user's own words. */
export function Room({
  room,
  onLeave,
  onRemoved,
  ...surface
}: Surface & { room: RoomSummary; onLeave: (() => void) | null; onRemoved(): void }) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const { theme, layout } = surface;
  const styles = useStyles(theme, layout.compact);
  const [view, dispatch] = useReducer(roomReducer, EMPTY_ROOM);
  const [page, setPage] = useState<MembersPage | null>(null);
  const subscription = useSubscription(watchRoom, { roomId: room.id }, dispatch);
  const older = useRpc(olderPosts);
  const before = view.posts?.[0]?.at;
  const readOlder = useCallback(async () => {
    if (before === undefined) return;
    try {
      dispatch({ type: "older", ...(await older({ roomId: room.id, before })) });
    } catch {
      toast.error(t("failed"));
    }
  }, [before, older, room.id, t, toast]);
  const showMembers = useCallback(() => setPage("members"), []);
  const add = useCallback(() => setPage("add"), []);
  const button = { theme, compact: layout.compact };
  return (
    <View style={styles.room}>
      <View style={styles.head}>
        {onLeave ? <TextButton label={t("allRooms")} onPress={onLeave} {...button} /> : null}
        <Text numberOfLines={1} style={styles.headTitle}>
          {room.name}
        </Text>
        <TextButton
          label={t("members", { count: view.members.length })}
          onPress={showMembers}
          {...button}
        />
      </View>
      {subscription.status === "error" ? (
        <View style={styles.empty}>
          <Text style={styles.text}>{t("loadFailed")}</Text>
        </View>
      ) : null}
      {view.posts?.length === 0 ? (
        <Silence isEmpty={view.members.length === 0} onAdd={add} theme={theme} layout={layout} />
      ) : null}
      {view.posts && view.posts.length > 0 ? (
        <Posts
          posts={view.posts}
          onOlder={view.hasOlder ? readOlder : null}
          theme={theme}
          layout={layout}
        />
      ) : null}
      {view.posts === null ? <View style={styles.posts} /> : null}
      <LongExchange roomId={room.id} view={view} theme={theme} layout={layout} />
      <Write roomId={room.id} members={view.members} theme={theme} layout={layout} />
      <MembersDialog
        roomId={room.id}
        members={view.members}
        page={page}
        onPage={setPage}
        onRemoved={onRemoved}
        {...surface}
      />
    </View>
  );
}

/** A room where nothing was said: how to speak there, or who to bring in first. */
function Silence({
  isEmpty,
  onAdd,
  theme,
  layout,
}: Omit<Surface, "navigation"> & { isEmpty: boolean; onAdd(): void }) {
  const { t } = useTranslation(messages);
  const styles = useStyles(theme, layout.compact);
  return (
    <View style={styles.empty}>
      <Text style={styles.text}>{t(isEmpty ? "noMember" : "nothingSaid")}</Text>
      <Text style={styles.emptyText}>{t(isEmpty ? "noMemberHint" : "nothingSaidHint")}</Text>
      {isEmpty ? (
        <Button label={t("add")} theme={theme} compact={layout.compact} onPress={onAdd} />
      ) : null}
    </View>
  );
}

/** Two members who only answer each other: the user sees it, and stops it with one click. */
function LongExchange({
  roomId,
  view,
  theme,
  layout,
}: Omit<Surface, "navigation"> & { roomId: string; view: RoomView }) {
  const { t } = useTranslation(messages);
  const styles = useStyles(theme, layout.compact);
  const { exchange } = view;
  const members = view.members.filter(({ agentId }) => exchange?.agentIds.includes(agentId));
  if (!exchange || members.length === 0) return null;
  const names = members.map(({ name }) => `@${name}`).join(", ");
  return (
    <View style={styles.notice}>
      <Text style={styles.text}>{t("exchange", { names, posts: exchange.posts })}</Text>
      <View style={styles.actions}>
        {members.map(({ agentId, name }) => (
          <Disconnect
            key={agentId}
            roomId={roomId}
            agentId={agentId}
            name={name}
            theme={theme}
            layout={layout}
          />
        ))}
      </View>
    </View>
  );
}

function Disconnect({
  roomId,
  agentId,
  name,
  theme,
  layout,
}: Omit<Surface, "navigation"> & { roomId: string; agentId: string; name: string }) {
  const { t } = useTranslation(messages);
  const change = useChangeMember(roomId);
  const disconnect = useCallback(() => void change(agentId, "disconnect"), [agentId, change]);
  return (
    <TextButton
      label={t("disconnectName", { name: `@${name}` })}
      theme={theme}
      compact={layout.compact}
      onPress={disconnect}
    />
  );
}
