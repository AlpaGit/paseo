import type { Member } from "../../shared/rooms/contracts.js";
import { ownAgentId } from "../switch/a1pa-ids.js";
import type { Room } from "./store.js";

/** A chat, as far as rooms need it. Archived and background ones are never listed. */
export interface Chat {
  id: string;
  title: string | null;
  createdAt: string;
  isWorking: boolean;
  /** The chat that started it. */
  parentId: string | null;
  project: { key: string; name: string } | null;
  /** It came from a1pa: most of those only wait to be read, so none is a member by its project. */
  isImported: boolean;
}

/** Where a chat's room is: one that exists, or its project's, which its first post makes. */
export type Place = { room: Room } | { project: { key: string; name: string } };

/** A chain of launches is short; damaged labels never make this run on. */
const MAX_LAUNCHES = 16;

/**
 * The room the user put the chat in; else the room of the chat that started it, so that a
 * coordinator and its agents talk in one room whatever their folders; else its project's. Null for
 * a chat the user took out.
 */
export function placeOf(
  chat: Chat,
  chats: ReadonlyMap<string, Chat>,
  rooms: readonly Room[],
  steps = MAX_LAUNCHES,
): Place | null {
  const chosen = rooms.find((room) => room.added.includes(chat.id));
  if (chosen) return { room: chosen };
  const place = placeByRule(chat, chats, rooms, steps);
  return place && "room" in place && place.room.removed.includes(chat.id) ? null : place;
}

export function placeByRule(
  chat: Chat,
  chats: ReadonlyMap<string, Chat>,
  rooms: readonly Room[],
  steps = MAX_LAUNCHES,
): Place | null {
  const parent = chat.parentId === null || steps === 0 ? undefined : chats.get(chat.parentId);
  const above = parent && placeOf(parent, chats, rooms, steps - 1);
  if (above) return above;
  const { project } = chat;
  if (!project) return null;
  const room = rooms.find((candidate) => candidate.projectKey === project.key);
  return room ? { room } : { project };
}

/** A name for `@`: the first words of a title. */
export function shortName(title: string | null): string {
  const words = (title ?? "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.slice(0, 3).join("-") || "chat";
}

/** The members of a room, oldest first, so that a name taken twice stays with the first. */
export function membersOf(
  room: Room,
  chats: ReadonlyMap<string, Chat>,
  rooms: readonly Room[],
): Member[] {
  const taken = new Set<string>();
  return [...chats.values()]
    .filter((chat) => {
      if (chat.isImported && !room.added.includes(chat.id)) return false;
      const place = placeOf(chat, chats, rooms);
      return place !== null && "room" in place && place.room === room;
    })
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
    .map((chat) => {
      const base = shortName(chat.title);
      let name = base;
      for (let copy = 2; taken.has(name); copy++) name = `${base}-${copy}`;
      taken.add(name);
      return {
        agentId: chat.id,
        name,
        title: chat.title,
        isWorking: chat.isWorking,
        isConnected: !room.disconnected.includes(chat.id),
      };
    });
}

/** An @name on its own: not an address, not in code. */
const MENTION = /(?<![\p{L}\p{N}])@([\p{L}\p{N}](?:[\p{L}\p{N}_-]*[\p{L}\p{N}])?)/gu;
const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;

/** The members a text names, by their name or their agent ID (a1pa's too), each once. */
export function mentioned(text: string, members: readonly Member[]): Member[] {
  const names = new Set<string>();
  for (const match of text.replace(CODE, " ").matchAll(MENTION)) names.add(match[1]!.toLowerCase());
  const agentIds = new Set([...names].map(ownAgentId));
  return members.filter(({ name, agentId }) => names.has(name) || agentIds.has(agentId));
}
