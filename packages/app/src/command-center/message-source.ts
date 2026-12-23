import type { PluginFoundMessage } from "@getpaseo/plugin/client";
import { pluginRegistry } from "@/plugins/registry";
import type { InstalledPlugin, PluginMessageSearchContribution } from "@/plugins/types";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import type { SearchBatches, SearchHit, SearchSource } from "@/search";
import { findMessageWords } from "./message-words";

/** What was said in the chats, or what the agents did. */
export type MessagePart = "said" | "steps";

export interface FoundMessage extends PluginFoundMessage {
  kind: "message";
  part: MessagePart;
  serverId: string;
}

export interface MessageScope {
  /** The parts to search. */
  messages: readonly MessagePart[];
}

export interface MessageSearcher {
  serverId: string;
  title: string;
  searchingTitle: string;
  stepsTitle: string;
  search: PluginMessageSearchContribution["search"];
}

/** The message searches the plugins of the connected hosts add. */
export function connectedMessageSearchers(): MessageSearcher[] {
  const runtime = getHostRuntimeStore();
  return pluginRegistry
    .getSnapshot()
    .filter(({ serverId }) => runtime.getSnapshot(serverId)?.connectionStatus === "online")
    .flatMap((plugin) =>
      (plugin.messageSearches ?? []).map((search) => messageSearcher(plugin, search)),
    );
}

function messageSearcher(
  plugin: InstalledPlugin,
  { title, searchingTitle, stepsTitle, search }: PluginMessageSearchContribution,
): MessageSearcher {
  const text = (value: typeof title) => plugin.i18n.resolve(value, plugin.locale);
  return {
    serverId: plugin.serverId,
    title: text(title),
    searchingTitle: text(searchingTitle),
    stepsTitle: text(stepsTitle),
    search,
  };
}

export function messageSourceId(part: MessagePart): string {
  return `messages:${part}`;
}

/**
 * The messages the plugins find. Each answer holds all the ones before it, so the session places
 * only what is new, below the rows already there.
 */
export function createMessageSource(input: {
  part: MessagePart;
  searchers: readonly MessageSearcher[];
  /** What a running search says of itself; null once it is over. */
  onNote(note: string | null): void;
}): SearchSource<MessageScope, FoundMessage> {
  const { part, searchers, onNote } = input;
  return {
    id: messageSourceId(part),
    search(query, scope, signal) {
      onNote(null);
      if (!scope.messages.includes(part) || searchers.length === 0) return { now: [] };
      return { now: [], later: answers({ query: query.trim(), part, searchers, onNote, signal }) };
    },
    stillMatches(query, scope, hit) {
      return scope.messages.includes(part) && findMessageWords(hit.value.excerpt, query).hasEvery;
    },
  };
}

function toHits(
  serverId: string,
  part: MessagePart,
  messages: readonly PluginFoundMessage[],
): SearchHit<FoundMessage>[] {
  return messages.map((message) => ({
    key: `message:${serverId}:${message.agentId}:${message.seq}`,
    value: { ...message, kind: "message", part, serverId },
  }));
}

async function* answers(input: {
  query: string;
  part: MessagePart;
  searchers: readonly MessageSearcher[];
  onNote(note: string | null): void;
  signal: AbortSignal;
}): SearchBatches<FoundMessage> {
  const { query, part, searchers, onNote, signal } = input;
  const waiting: SearchHit<FoundMessage>[][] = [];
  const running = new Set(searchers);
  let failure: Error | null = null;
  let wake = () => {};
  const stopWaiting = () => wake();
  signal.addEventListener("abort", stopWaiting, { once: true });
  onNote(searchers[0].searchingTitle);
  const stops = searchers.map((searcher) =>
    searcher.search(
      { query, steps: part === "steps" },
      {
        found(messages, note) {
          if (signal.aborted) return;
          waiting.push(toHits(searcher.serverId, part, messages));
          if (note === undefined) running.delete(searcher);
          else onNote(`${searcher.title} (${note})`);
          wake();
        },
        failed(error) {
          failure = error;
          running.delete(searcher);
          wake();
        },
      },
    ),
  );
  try {
    while (!signal.aborted) {
      const batch = waiting.shift();
      if (batch) yield batch;
      else if (running.size === 0) break;
      else await new Promise<void>((resolve) => (wake = resolve));
    }
    if (failure && !signal.aborted) throw failure;
  } finally {
    signal.removeEventListener("abort", stopWaiting);
    for (const stop of stops) void stop();
    if (!signal.aborted) onNote(null);
  }
}
