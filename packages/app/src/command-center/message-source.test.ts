import { afterEach, expect, it } from "vitest";
import type { PluginFoundMessage, PluginMessageSearchObserver } from "@getpaseo/plugin/client";
import { createSearchSession } from "@/search";
import {
  createMessageSource,
  type FoundMessage,
  type MessageScope,
  type MessageSearcher,
} from "./message-source";
import { findMessageWords } from "./message-words";

function message(agentId: string, seq: number, excerpt: string): PluginFoundMessage {
  return {
    agentId,
    seq,
    excerpt,
    provider: "claude",
    workspaceId: "w",
    title: "Chat",
    project: null,
    isArchived: false,
    time: 0,
    author: "user",
    epoch: "e",
    target: { seq, role: "user", text: "cache" },
  };
}

/** A plugin that answers when the test says so. */
function fakePlugin() {
  const asked: {
    query: string;
    steps: boolean;
    observer: PluginMessageSearchObserver;
    stopped: boolean;
  }[] = [];
  const searcher: MessageSearcher = {
    serverId: "host",
    title: "Messages",
    searchingTitle: "Searching",
    stepsTitle: "Steps",
    search({ query, steps }, observer) {
      const search = { query, steps, observer, stopped: false };
      asked.push(search);
      return () => {
        search.stopped = true;
      };
    },
  };
  return { asked, searcher };
}

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

function searchWith(searcher: MessageSearcher) {
  const notes: (string | null)[] = [];
  const session = createSearchSession<MessageScope, FoundMessage>({
    sources: [
      createMessageSource({
        part: "said",
        searchers: [searcher],
        onNote: (note) => notes.push(note),
      }),
    ],
    debounceMs: 0,
  });
  closers.push(session.close);
  return {
    notes,
    session,
    ask: (query: string) => session.ask(query, { messages: ["said"] }),
    rows: () => session.getSnapshot().rows.map(({ value }) => value.excerpt),
  };
}

it("adds what each answer brings below the rows already there, until the search is over", async () => {
  const { asked, searcher } = fakePlugin();
  const { ask, rows, notes, session } = searchWith(searcher);
  ask("cache");
  await expect.poll(() => asked.length).toBe(1);
  const { observer } = asked[0];
  observer.found([message("a", 2, "le cache")], "40%");
  await expect.poll(rows).toEqual(["le cache"]);
  expect(session.getSnapshot().pending).toBe(true);
  observer.found([message("b", 1, "un cache récent"), message("a", 2, "le cache")]);
  await expect.poll(rows).toEqual(["le cache", "un cache récent"]);
  await expect.poll(() => session.getSnapshot().pending).toBe(false);
  expect(notes).toEqual([null, "Searching", "Messages (40%)", null]);
  expect(asked[0].stopped).toBe(true);
});

it("stops the last search when the user types on, and keeps the rows that still match", async () => {
  const { asked, searcher } = fakePlugin();
  const { ask, rows } = searchWith(searcher);
  ask("cac");
  await expect.poll(() => asked.length).toBe(1);
  asked[0].observer.found([message("a", 1, "le Cache"), message("a", 2, "un cactus")], "1%");
  await expect.poll(rows).toHaveLength(2);
  ask("cache");
  expect(rows()).toEqual(["le Cache"]);
  await expect.poll(() => asked.map(({ stopped }) => stopped)).toEqual([true, false]);
  asked[0].observer.found([message("a", 3, "trop tard cache")]);
  asked[1].observer.found([message("a", 1, "le Cache")]);
  await expect.poll(rows).toEqual(["le Cache"]);
});

it("tells why a search failed", async () => {
  const { asked, searcher } = fakePlugin();
  const { ask, session } = searchWith(searcher);
  ask("cache");
  await expect.poll(() => asked.length).toBe(1);
  asked[0].observer.failed(new Error("Host stopped"));
  await expect
    .poll(() => session.getSnapshot().errors.map(({ message: text }) => text))
    .toEqual(["Host stopped"]);
});

it("marks words from their start, whatever their case, accents and ligatures", () => {
  const text = "Le Cœur du réseau, l'été : réseaux ou à-côté.";
  const marked = (query: string) =>
    findMessageWords(text, query).ranges.map(({ start, length }) =>
      text.slice(start, start + length),
    );
  expect(marked("coeur RESEAU")).toEqual(["Cœur", "réseau", "réseaux"]);
  expect(marked("ou")).toEqual(["ou"]);
  expect(findMessageWords(text, "été réseau").hasEvery).toBe(true);
  expect(findMessageWords(text, "été hiver").hasEvery).toBe(false);
});
