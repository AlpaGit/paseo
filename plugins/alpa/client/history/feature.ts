import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { findMessages, MAX_QUERY_CHARS } from "../../shared/history/contracts.js";
import { messages } from "./messages.js";

/** The user's search in every conversation, from the Command Center. */
export function contributeHistory(client: PluginClientContext): PluginCleanup {
  return client.addMessageSearch({
    id: "messages",
    title: messages.message("title"),
    searchingTitle: messages.message("searching"),
    stepsTitle: messages.message("steps"),
    search({ query, steps }, observer) {
      const subscription = client.subscribe(
        findMessages,
        { query: query.slice(0, MAX_QUERY_CHARS), steps },
        ({ messages: found, progress }) =>
          observer.found(
            found,
            progress === null
              ? undefined
              : client.i18n.t(messages, "partial", { percent: Math.floor(progress * 100) }),
          ),
        { onClosed: ({ error }) => error && observer.failed(error) },
      );
      // Typing on drops a search before the host answered it; a failure comes by `onClosed`.
      subscription.ready.catch(() => undefined);
      return () => subscription();
    },
  });
}
