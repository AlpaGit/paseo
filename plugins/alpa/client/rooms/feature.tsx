import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useCallback } from "react";
import { roomOfChat } from "../../shared/rooms/contracts.js";
import { messages } from "./messages.js";
import { createRoomsScreen, SCREEN } from "./screen.js";
import { createRoomsSource } from "./state.js";

const ICON = "MessagesSquare";

export function contributeRooms(client: PluginClientContext): PluginCleanup {
  const source = createRoomsSource();

  /** There once a room exists: until then, rooms are only in the Command Center. */
  function RoomsRow({ currentScreen, openScreen }: PluginSidebarItemProps) {
    const rooms = source.useRooms();
    const open = useCallback(() => openScreen({ screenId: SCREEN }), [openScreen]);
    if (!rooms || rooms.length === 0) return null;
    return <SidebarRow icon={ICON} active={currentScreen?.screenId === SCREEN} onPress={open} />;
  }

  const removers = [
    source.start(client),
    client.addScreen({
      id: SCREEN,
      title: messages.message("title"),
      Component: createRoomsScreen(source),
    }),
    client.addSidebarHeaderItem({
      id: SCREEN,
      title: messages.message("title"),
      Component: RoomsRow,
    }),
    client.addCommandCenterItem({
      id: "rooms",
      title: messages.message("commandOpen"),
      icon: ICON,
      keywords: ["room", "salon", "group", "groupe", "agents"],
      context: "global",
      onSelect: ({ openScreen }) => openScreen({ screenId: SCREEN }),
    }),
    client.addCommandCenterItem({
      id: "room-of-chat",
      title: messages.message("commandOfChat"),
      icon: ICON,
      keywords: ["room", "salon", "group", "groupe"],
      context: "agent",
      async onSelect({ agent, rpc, openScreen }) {
        const { roomId } = await rpc(roomOfChat, { agentId: agent.id });
        openScreen({ screenId: SCREEN, ...(roomId ? { params: { room: roomId } } : {}) });
      },
    }),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
