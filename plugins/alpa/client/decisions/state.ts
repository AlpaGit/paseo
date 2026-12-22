import type { PluginClientContext } from "@getpaseo/plugin/client";
import { useSyncExternalStore } from "react";
import {
  followDecisions,
  type ChatDecisions,
  type DecisionsState,
} from "../../shared/decisions/contracts.js";

const EMPTY: DecisionsState = { auto: false, chats: [] };

/** What waits on this host: one subscription, shared by every surface of the feature. */
export function createDecisionsSource() {
  let state = EMPTY;
  const listeners = new Set<() => void>();

  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function update(next: DecisionsState): void {
    const before = new Map(state.chats.map((chat) => [chat.agentId, chat]));
    // A chat that did not change keeps its object, so its surfaces do not render again.
    const chats = next.chats.map((chat) => {
      const known = before.get(chat.agentId);
      return known && JSON.stringify(known) === JSON.stringify(chat) ? known : chat;
    });
    state = { auto: next.auto, chats };
    for (const listener of listeners) listener();
  }

  function useSelected<Selection>(select: (state: DecisionsState) => Selection): Selection {
    const read = () => select(state);
    return useSyncExternalStore(subscribe, read, read);
  }

  return {
    /** The host sends everything again when the connection comes back. */
    start(client: PluginClientContext): () => void {
      const subscription = client.subscribe(followDecisions, {}, update);
      // A user without the right to run plugins sees no decisions; nothing else depends on it.
      subscription.ready.catch((error: unknown) => console.warn("[decisions]", error));
      return subscription;
    },
    useAuto: () => useSelected((current) => current.auto),
    useChats: () => useSelected((current) => current.chats),
    useChat: (agentId: string) =>
      useSelected(({ chats }) => chats.find((chat) => chat.agentId === agentId)),
    useWorkspaceCount: (workspaceId: string) =>
      useSelected(({ chats }) =>
        chats.reduce(
          (total, chat) => (chat.workspaceId === workspaceId ? total + openCount(chat) : total),
          0,
        ),
      ),
  };
}
export type DecisionsSource = ReturnType<typeof createDecisionsSource>;

export function openCount(chat: ChatDecisions): number {
  return chat.sets.reduce((total, set) => total + set.open.length, 0);
}
