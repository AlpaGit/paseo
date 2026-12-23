import path from "node:path";
import type { PluginCleanup } from "@getpaseo/plugin";
import { defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  changeMember,
  createRoom,
  followRooms,
  MAX_POST_CHARS,
  olderPosts,
  postInRoom,
  removeRoom,
  roomOfChat,
  watchRoom,
} from "../../shared/rooms/contracts.js";
import { resolveHome } from "../accounts/store.js";
import { whenDaemonStarts } from "../start.js";
import { shareRooms } from "./for-import.js";
import { RoomLog } from "./log.js";
import { MEMBERS_DESCRIPTION, POST_DESCRIPTION, READ_DESCRIPTION } from "./prompt.js";
import { RoomsRuntime } from "./runtime.js";
import { RoomStore } from "./store.js";

export function contributeRooms(server: PluginServerContext): PluginCleanup {
  const directory = path.join(resolveHome(process.env), "alpa", "rooms");
  const runtime = new RoomsRuntime({
    store: new RoomStore(directory),
    log: new RoomLog(directory),
    notifications: server.notifications,
    now: Date.now,
    warn: (message, error) => console.warn(`[rooms] ${message}`, error),
  });
  const stopSharing = shareRooms(runtime);
  const stopWaiting = whenDaemonStarts((paseo) => {
    runtime
      .daemonStarted(paseo)
      .catch((error: unknown) => console.warn("[rooms] could not recover", error));
  });

  const tools = [
    defineAgentTool({
      name: "room_post",
      description: POST_DESCRIPTION,
      input: z.object({ text: z.string().trim().min(1).max(MAX_POST_CHARS) }),
      execute: async ({ text }, context) => ({ text: await runtime.post(context, text) }),
    }),
    defineAgentTool({
      name: "room_read",
      description: READ_DESCRIPTION,
      input: z.object({}),
      execute: async (_input, context) => ({ text: await runtime.read(context) }),
    }),
    defineAgentTool({
      name: "room_members",
      description: MEMBERS_DESCRIPTION,
      input: z.object({}),
      execute: async (_input, context) => ({ text: await runtime.members(context) }),
    }),
  ];
  server.addHook("agent.open.before", async ({ request }) => {
    // A background agent is a hidden helper: it is in no room.
    if (request.background || !request.capabilities.tools) return;
    return { ...request, tools: [...request.tools, ...tools] };
  });
  server.addHook("agent.create.after", () => runtime.emitMembers());
  server.addHook("agent.archive.after", ({ agent }) => runtime.archived(agent.id));

  server.handle(followRooms, (_input, { push }) => runtime.follow((rooms) => void push({ rooms })));
  server.handle(watchRoom, ({ roomId }, { paseo, push }) =>
    runtime.watch(roomId, { paseo, push: (event) => void push(event) }),
  );
  server.handle(olderPosts, ({ roomId, before }) => runtime.older(roomId, before));
  server.handle(postInRoom, async ({ roomId, text }, { paseo }) => ({
    unreached: await runtime.postAsUser(paseo, roomId, text),
  }));
  server.handle(createRoom, async ({ name }) => ({ roomId: await runtime.create(name) }));
  server.handle(removeRoom, async ({ roomId }) => {
    await runtime.remove(roomId);
    return {};
  });
  server.handle(changeMember, async (input, { paseo }) => {
    await runtime.change(paseo, input);
    return {};
  });
  server.handle(roomOfChat, async ({ agentId }, { paseo }) => ({
    roomId: await runtime.roomOf(paseo, agentId),
  }));
  return () => {
    stopWaiting();
    stopSharing();
  };
}
