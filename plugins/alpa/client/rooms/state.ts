import type { PluginClientContext } from "@getpaseo/plugin/client";
import { useSyncExternalStore } from "react";
import {
  followRooms,
  type Member,
  type Post,
  type RoomEvent,
  type RoomSummary,
} from "../../shared/rooms/contracts.js";

/** The rooms of this host: one subscription, shared by the sidebar and the screen. */
export function createRoomsSource() {
  let rooms: RoomSummary[] | null = null;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const read = () => rooms;
  return {
    start(client: PluginClientContext): () => void {
      const subscription = client.subscribe(followRooms, {}, (event) => {
        rooms = event.rooms;
        for (const listener of listeners) listener();
      });
      // A user without the right to run plugins sees no room; nothing else depends on it.
      subscription.ready.catch((error: unknown) => console.warn("[rooms]", error));
      return subscription;
    },
    /** Null until the host answered. */
    useRooms: () => useSyncExternalStore(subscribe, read, read),
  };
}
export type RoomsSource = ReturnType<typeof createRoomsSource>;

export interface RoomView {
  members: Member[];
  /** Null until the room opened. */
  posts: Post[] | null;
  hasOlder: boolean;
  exchange: { agentIds: string[]; posts: number } | null;
}

export const EMPTY_ROOM: RoomView = { members: [], posts: null, hasOlder: false, exchange: null };

export type RoomAction = RoomEvent | { type: "older"; posts: Post[]; hasOlder: boolean };

/** Posts can come twice while a room opens, and out of order: each has its place. */
function merge(posts: readonly Post[], more: readonly Post[]): Post[] {
  const byPlace = new Map([...posts, ...more].map((post) => [post.at, post]));
  return [...byPlace.values()].sort((left, right) => left.at - right.at);
}

export function roomReducer(view: RoomView, action: RoomAction): RoomView {
  switch (action.type) {
    case "members":
      return { ...view, members: action.members };
    case "latest":
      // The connection came back: older posts read before stay only if nothing is missing between.
      return { ...view, posts: action.posts, hasOlder: action.hasOlder };
    case "posted":
      return { ...view, posts: merge(view.posts ?? [], [action.post]) };
    case "older":
      return { ...view, posts: merge(action.posts, view.posts ?? []), hasOlder: action.hasOlder };
    case "exchange":
      return { ...view, exchange: action.exchange };
  }
}

/** What stands after the last @ while its name is being written; null elsewhere. */
export function nameBeingWritten(text: string): string | null {
  return /(?:^|[^\p{L}\p{N}])@([\p{L}\p{N}_-]*)$/u.exec(text)?.[1]?.toLowerCase() ?? null;
}
