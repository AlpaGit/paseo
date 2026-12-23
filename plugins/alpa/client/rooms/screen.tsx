import { useRpc, useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Loading, Modal, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { createRoom, type RoomSummary } from "../../shared/rooms/contracts.js";
import { Button, TextButton, useHover } from "../decisions/button.js";
import { messages } from "./messages.js";
import { shortTime } from "./posts.js";
import { Room } from "./room.js";
import type { RoomsSource } from "./state.js";
import { useStyles } from "./styles.js";

export const SCREEN = "rooms";

type Surface = Pick<PluginScreenProps, "theme" | "layout">;

export function createRoomsScreen(source: RoomsSource) {
  /** The rooms beside the one that is open; on a phone, one or the other. */
  return function RoomsScreen({
    params,
    openScreen,
    navigation,
    theme,
    layout,
  }: PluginScreenProps) {
    const { t } = useTranslation(messages);
    const styles = useStyles(theme, layout.compact);
    const rooms = source.useRooms();
    const open = useCallback(
      (roomId: string) => openScreen({ screenId: SCREEN, params: { room: roomId } }),
      [openScreen],
    );
    const leave = useCallback(() => openScreen({ screenId: SCREEN }), [openScreen]);
    if (!rooms) return <Loading />;
    const room = rooms.find(({ id }) => id === params.room);
    const showsList = !layout.compact || !room;
    return (
      <View style={styles.screen}>
        {showsList ? (
          <RoomList rooms={rooms} openId={room?.id} onOpen={open} theme={theme} layout={layout} />
        ) : null}
        {room ? (
          <Room
            key={room.id}
            room={room}
            onLeave={layout.compact ? leave : null}
            onRemoved={leave}
            theme={theme}
            layout={layout}
            navigation={navigation}
          />
        ) : null}
        {!room && !layout.compact ? (
          <View style={styles.empty}>
            <Text style={styles.text}>{t(rooms.length > 0 ? "choose" : "empty")}</Text>
            {rooms.length > 0 ? null : <Text style={styles.emptyText}>{t("emptyHint")}</Text>}
          </View>
        ) : null}
      </View>
    );
  };
}

function RoomList({
  rooms,
  openId,
  onOpen,
  theme,
  layout,
}: Surface & {
  rooms: readonly RoomSummary[];
  openId: string | undefined;
  onOpen(roomId: string): void;
}) {
  const { t } = useTranslation(messages);
  const styles = useStyles(theme, layout.compact);
  const [isCreating, setIsCreating] = useState(false);
  const create = useCallback(() => setIsCreating(true), []);
  return (
    <ScrollView style={styles.list} contentContainerStyle={styles.listBody}>
      {rooms.map((room) => (
        <RoomRow
          key={room.id}
          room={room}
          isOpen={room.id === openId}
          onOpen={onOpen}
          theme={theme}
          layout={layout}
        />
      ))}
      {rooms.length === 0 && layout.compact ? (
        <View style={styles.empty}>
          <Text style={styles.text}>{t("empty")}</Text>
          <Text style={styles.emptyText}>{t("emptyHint")}</Text>
        </View>
      ) : null}
      <View style={styles.row}>
        <TextButton label={t("newRoom")} theme={theme} compact={layout.compact} onPress={create} />
      </View>
      <NewRoom
        isOpen={isCreating}
        onOpenChange={setIsCreating}
        onCreated={onOpen}
        theme={theme}
        layout={layout}
      />
    </ScrollView>
  );
}

function RoomRow({
  room,
  isOpen,
  onOpen,
  theme,
  layout,
}: Surface & { room: RoomSummary; isOpen: boolean; onOpen(roomId: string): void }) {
  const { locale } = useTranslation(messages);
  const styles = useStyles(theme, layout.compact);
  const { hovered, ...hover } = useHover();
  const open = useCallback(() => onOpen(room.id), [onOpen, room.id]);
  return (
    <Pressable
      accessibilityRole="button"
      aria-current={isOpen}
      onPress={open}
      {...hover}
      style={isOpen || hovered ? styles.rowActive : styles.row}
    >
      <Text numberOfLines={1} style={styles.text}>
        {room.name}
      </Text>
      {room.lastPostAt === null ? null : (
        <Text style={styles.muted}>{shortTime(room.lastPostAt, locale)}</Text>
      )}
    </Pressable>
  );
}

function NewRoom({
  isOpen,
  onOpenChange,
  onCreated,
  theme,
  layout,
}: Surface & {
  isOpen: boolean;
  onOpenChange(isOpen: boolean): void;
  onCreated(roomId: string): void;
}) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const styles = useStyles(theme, layout.compact);
  const create = useRpc(createRoom);
  const [name, setName] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const words = name.trim();
  const save = useCallback(async () => {
    if (!words) return;
    setIsSaving(true);
    try {
      const { roomId } = await create({ name: words });
      setName("");
      onOpenChange(false);
      onCreated(roomId);
    } catch {
      toast.error(t("failed"));
    }
    setIsSaving(false);
  }, [create, onCreated, onOpenChange, t, toast, words]);
  return (
    <Modal title={t("newRoom")} open={isOpen} onOpenChange={onOpenChange}>
      <Modal.Content>
        <Text style={styles.muted}>{t("newRoomHint")}</Text>
        <View style={styles.write}>
          <TextInput
            autoFocus
            accessibilityLabel={t("roomName")}
            placeholder={t("roomNamePlaceholder")}
            placeholderTextColor={theme.colors.foregroundMuted}
            maxLength={60}
            value={name}
            onChangeText={setName}
            onSubmitEditing={save}
            style={styles.input}
          />
          <Button
            primary
            label={t("create")}
            theme={theme}
            compact={layout.compact}
            disabled={!words || isSaving}
            onPress={save}
          />
        </View>
      </Modal.Content>
    </Modal>
  );
}
