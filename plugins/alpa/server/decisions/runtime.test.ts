import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentToolContext, PluginNotificationSendInput } from "@getpaseo/plugin/server";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  AUTO_KEY,
  type Answer,
  type AutoRow,
  type DecisionsState,
} from "../../shared/decisions/contracts.js";
import { answerWords } from "../../shared/decisions/questions.js";
import { pluginMessageId } from "../message-origin.js";
import type { QuestionToTake } from "./for-switch.js";
import { askInput } from "./prompt.js";
import { DecisionsRuntime } from "./runtime.js";
import { DecisionStore } from "./store.js";

type Paseo = AgentToolContext["paseo"];

const COLOR = {
  question: "Which color?",
  options: [{ label: "Blue" }, { label: "Green", recommended: true }],
};
const PUBLISH = {
  question: "Publish it?",
  options: [{ label: "Yes", recommended: true }, { label: "No" }],
  blocks: true,
};
const NAME = { question: "Which name?" };
const first: Answer = { kind: "picked", choices: [0] };
const second: Answer = { kind: "picked", choices: [1] };

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "alpa-decisions-"));
});
afterEach(async () => {
  // A write may still be under way in the folder.
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 10 });
});

/** A host with one chat and Paseo's queue: it takes an id once, and a running turn holds it. */
function createHost(options: { provider?: string } = {}) {
  const agent = {
    id: "chat",
    workspaceId: "workspace",
    parentAgentId: null,
    provider: options.provider ?? "claude",
    cwd: "/project",
    title: "Chat",
    background: false,
    archivedAt: null as string | null,
    metadata: {} as Record<string, never>,
  };
  const host = {
    agent,
    running: false,
    offline: false,
    clock: 1_000,
    /** What reached the agent, and how. */
    received: [] as { text: string; how: "turn" | "steered" }[],
    queue: [] as { id: string; text: string }[],
    taken: new Set<string>(),
    rows: new Map<string, AutoRow>(),
    notified: [] as PluginNotificationSendInput[],
    messages: [] as { id?: string; at: number }[],
    providers: {} as Record<string, { extends: string }>,
  };
  const handle = {
    current: () => agent,
    refresh: async () => ({ agent: { ...agent, status: host.running ? "running" : "idle" } }),
    setMetadata: async (patch: object) => void Object.assign(agent.metadata, patch),
    async send(text: string, { messageId }: { messageId: string }) {
      if (host.offline) throw new Error("offline");
      if (host.taken.has(messageId)) return;
      host.taken.add(messageId);
      host.messages.push({ id: messageId, at: host.clock });
      if (host.running) host.queue.push({ id: messageId, text });
      else host.received.push({ text, how: "turn" });
    },
    queue: {
      list: async () => ({ held: false, items: host.queue }),
      async promote(messageId: string) {
        const message = host.queue.find(({ id }) => id === messageId)!;
        host.queue = host.queue.filter((other) => other !== message);
        host.received.push({ text: message.text, how: "steered" });
      },
    },
    timeline: {
      async append({ id, data }: { id: string; data: AutoRow }) {
        if (Buffer.byteLength(JSON.stringify(data)) > 64 * 1024) throw new Error("too large");
        host.rows.set(id, structuredClone(data));
      },
      /** Two pages: the latest messages, then the lines written before them. */
      refetch: async ({ direction }: { direction: string }) => ({
        hasOlder: direction === "tail",
        startCursor: { epoch: "e", seq: 1 },
        entries:
          direction === "tail"
            ? host.messages.map(({ id, at }) => ({
                timestamp: new Date(at).toISOString(),
                item: { type: "user_message", text: "", ...(id ? { clientMessageId: id } : {}) },
              }))
            : [...host.rows].map(([id, data]) => ({
                timestamp: new Date(0).toISOString(),
                item: { type: "plugin", id, data: structuredClone(data) },
              })),
      }),
    },
  };
  const paseo = {
    agents: { ref: () => handle },
    config: { get: async () => ({ config: { providers: host.providers } }) },
  } as unknown as Paseo;

  function start(auto = false) {
    const errors: string[] = [];
    const runtime = new DecisionsRuntime({
      store: new DecisionStore(home),
      readAuto: async () => auto,
      now: () => host.clock,
      log: (message) => errors.push(message),
    });
    let state: DecisionsState = { auto: false, chats: [] };
    const context: Omit<AgentToolContext, "signal"> = {
      agent,
      paseo,
      notifications: {
        async send(input) {
          host.notified.push(input);
          return { status: "sent", notificationId: "n" };
        },
      },
    };
    return {
      runtime,
      errors,
      follow: () => runtime.follow((next) => (state = next)),
      ask: (input: object) => runtime.ask(askInput.parse(input), context),
      chat: () => state.chats[0],
      open: () => state.chats.flatMap(({ sets }) => sets.flatMap((set) => set.open)),
      answer(question: string, answer: Answer) {
        const set = state.chats[0]!.sets.find(({ open }) =>
          open.some((asked) => asked.question.text === question),
        )!;
        const { index } = set.open.find((asked) => asked.question.text === question)!;
        return runtime.answer(paseo, { agentId: agent.id, setId: set.id, index, answer });
      },
      dismiss: (index: number) =>
        runtime.dismiss(paseo, { agentId: agent.id, setId: state.chats[0]!.sets[0]!.id, index }),
      paseo,
    };
  }
  return { host, start };
}

test("a question returns at once, shows with its recommendation first, and notifies", async () => {
  const { host, start } = createHost();
  const app = start();
  await app.follow();
  const result = await app.ask({ questions: [COLOR, PUBLISH] });
  expect(result).toContain("Apply your recommendation (Green)");
  expect(result).toContain("Don't take the action that depends on it");
  expect(app.open()[0]!.question.choices.map(({ label }) => label)).toEqual(["Green", "Blue"]);
  expect(host.notified).toMatchObject([
    { title: "Chat", body: "Which color? (+1)", open: { type: "agent", agentId: "chat" } },
  ]);
  expect(host.received).toEqual([]);
});

test("answers leave in one message, with the last one", async () => {
  const { host, start } = createHost();
  const app = start();
  await app.follow();
  await app.ask({ questions: [COLOR, NAME] });
  await app.answer(COLOR.question, second);
  expect(app.open()).toHaveLength(1);
  expect(host.received).toEqual([]);
  await app.answer(NAME.question, { kind: "own", text: "Mimosa" });
  expect(host.received).toEqual([
    {
      how: "turn",
      text: "Answers to your questions:\n\n1. Which color?\nBlue\n\n2. Which name?\nIn my own words: Mimosa",
    },
  ]);
  expect(app.chat()).toBeUndefined();
});

test("two devices that answer the same question send one answer", async () => {
  const { host, start } = createHost();
  const app = start();
  await app.follow();
  await app.ask({ questions: [COLOR] });
  await Promise.all([app.answer(COLOR.question, first), app.answer(COLOR.question, second)]);
  expect(host.received.map(({ text }) => text)).toEqual([
    "Answers to your questions:\n\n1. Which color?\nGreen",
  ]);
});

test("an answer enters the running turn only where that does not cut it", async () => {
  const claude = createHost();
  claude.host.running = true;
  let app = claude.start();
  await app.follow();
  await app.ask({ questions: [COLOR] });
  await app.answer(COLOR.question, first);
  expect(claude.host.received).toMatchObject([{ how: "steered" }]);

  const custom = createHost({ provider: "my-codex" });
  custom.host.providers["my-codex"] = { extends: "codex" };
  custom.host.running = true;
  app = custom.start();
  await app.follow();
  await app.ask({ questions: [COLOR] });
  await app.answer(COLOR.question, first);
  expect(custom.host.received).toMatchObject([{ how: "steered" }]);

  const acp = createHost({ provider: "gemini" });
  acp.host.running = true;
  app = acp.start();
  await app.follow();
  await app.ask({ questions: [COLOR] });
  await app.answer(COLOR.question, first);
  expect(acp.host.received).toEqual([]);
  expect(acp.host.queue).toHaveLength(1);
});

test("an answer behind messages the user queued does not pull them into the turn", async () => {
  const { host, start } = createHost();
  host.running = true;
  host.queue.push({ id: "theirs", text: "And then the docs" });
  const app = start();
  await app.follow();
  await app.ask({ questions: [COLOR] });
  await app.answer(COLOR.question, first);
  expect(host.received).toEqual([]);
  expect(host.queue).toHaveLength(2);
});

test("questions and an answer the host refused survive a restart, and go once", async () => {
  const { host, start } = createHost();
  const before = start();
  await before.follow();
  await before.ask({ questions: [COLOR] });
  await before.ask({ questions: [NAME] });
  host.offline = true;
  await expect(before.answer(COLOR.question, first)).rejects.toThrow("offline");
  expect(before.chat()).toMatchObject({ unsent: true });

  host.offline = false;
  const after = start();
  await after.runtime.daemonStarted(after.paseo);
  // No app has to connect for the answer to leave.
  await expect.poll(() => host.received).toHaveLength(1);
  await after.follow();
  expect(after.open().map(({ question }) => question.text)).toEqual([NAME.question]);
  await after.runtime.retry(after.paseo, "chat");
  expect(host.received).toHaveLength(1);
});

test("automatic decisions take what is recommended, never what blocks, and say so", async () => {
  const { host, start } = createHost();
  const app = start(true);
  await app.follow();
  const result = await app.ask({ questions: [COLOR, PUBLISH, NAME] });
  expect(result).toContain("decided: Green");
  expect(app.open().map(({ question }) => question.text)).toEqual([
    PUBLISH.question,
    NAME.question,
  ]);
  const decided = {
    decisions: [{ question: { text: COLOR.question }, answer: first, revision: 0 }],
  };
  expect(app.chat()).toMatchObject({ automatic: [decided] });
  expect(host.rows.size).toBe(0);
  await app.runtime.turnEnded(app.paseo, "chat");
  expect([...host.rows.values()]).toMatchObject([decided]);
  expect(app.chat()).toMatchObject({ automatic: [] });
  expect(host.received).toEqual([]);
});

test("a chat's own choice wins over the setting, and turning it on takes what waits", async () => {
  const { host, start } = createHost();
  const app = start(true);
  await app.follow();
  await app.runtime.setChatAuto(app.paseo, "chat", false);
  await app.ask({ questions: [COLOR] });
  await app.ask({ questions: [PUBLISH] });
  expect(app.open()).toHaveLength(2);
  await app.runtime.setChatAuto(app.paseo, "chat", true);
  expect(host.agent.metadata).toEqual({ [AUTO_KEY]: true });
  expect(app.open().map(({ question }) => question.text)).toEqual([PUBLISH.question]);
  expect(host.received).toHaveLength(1);
  expect(app.chat()!.automatic[0]!.decisions).toHaveLength(1);
});

/** Turned on for all, so that every recommendation is taken; `change` answers as a device does. */
async function automaticChat() {
  const { host, start } = createHost();
  const app = start(true);
  await app.follow();
  const change = (row: AutoRow, index: number, answer: Answer) => {
    const { revision } = row.decisions[index]!;
    return app.runtime.change(app.paseo, {
      agentId: "chat",
      rowId: row.id,
      index,
      revision,
      answer,
    });
  };
  const written = () => structuredClone([...host.rows.values()]);
  const endTurn = () => app.runtime.turnEnded(app.paseo, "chat");
  return { host, app, change, written, endTurn };
}

test("an automatic answer can be changed during its turn and after, and the agent is told", async () => {
  const { host, app, change, written, endTurn } = await automaticChat();
  await app.ask({ questions: [COLOR] });
  const seen = structuredClone(app.chat()!.automatic[0]!);
  await app.ask({ questions: [{ ...COLOR, question: "Which background?" }] });
  await change(seen, 0, first);
  expect(host.received).toEqual([]);
  await change(seen, 0, second);
  await endTurn();
  expect(written()).toMatchObject([
    {
      decisions: [
        { answer: second, revision: 1 },
        { answer: first, revision: 0 },
      ],
    },
  ]);

  await change(written()[0]!, 0, { kind: "own", text: "Red" });
  expect(host.received.map(({ text }) => text)).toEqual([
    "Answers to your questions:\n\n1. Which color?\nBlue (my answer changes: it was Green)",
    "Answers to your questions:\n\n1. Which color?\nIn my own words: Red (my answer changes: it was Blue)",
  ]);
  expect(written()).toMatchObject([{ decisions: [{ answer: { text: "Red" }, revision: 2 }, {}] }]);
});

test("two changes to one line made from the same view both stay", async () => {
  const { host, app, change, written, endTurn } = await automaticChat();
  await app.ask({ questions: [COLOR, { ...COLOR, question: "Which background?" }] });
  await endTurn();
  const [seen] = written();
  expect(await Promise.all([change(seen!, 0, second), change(seen!, 1, second)])).toEqual([
    true,
    true,
  ]);
  expect(written()[0]!.decisions.map(({ answer }) => answer)).toEqual([second, second]);
  expect(host.received).toHaveLength(2);
});

test("a repeated change sends nothing more, and one made from an old view is refused", async () => {
  const { host, app, change, written, endTurn } = await automaticChat();
  await app.ask({ questions: [COLOR] });
  await endTurn();
  const [seen] = written();
  const long = { kind: "own", text: "Red ".repeat(1_000).trim() } as const;
  expect(await Promise.all([change(seen!, 0, long), change(seen!, 0, long)])).toEqual([true, true]);
  expect(host.received).toHaveLength(1);
  expect(host.received[0]!.text).toContain(long.text);
  expect(await change(seen!, 0, second)).toBe(false);
  expect(host.received).toHaveLength(1);
  expect(written()[0]!.decisions[0]).toMatchObject({ revision: 1 });
});

test("a change the host refused is kept with its line, and both go once", async () => {
  const { host, app, change, written, endTurn } = await automaticChat();
  await app.ask({ questions: [COLOR] });
  await endTurn();
  const [seen] = written();
  host.offline = true;
  await expect(change(seen!, 0, second)).rejects.toThrow("offline");
  host.offline = false;
  expect(await change(seen!, 0, second)).toBe(true);
  expect(host.received).toHaveLength(1);
  expect(written()[0]!.decisions[0]).toMatchObject({ answer: second, revision: 1 });
});

test("a turn that decides a lot writes lines Paseo accepts, even all changed at length", async () => {
  const { app, change, written, endTurn } = await automaticChat();
  const heavy = {
    question: "\u0001".repeat(499) + "?",
    context: "é".repeat(1_000),
    options: Array.from({ length: 12 }, (_, index) => ({
      label: `${index}${"é".repeat(190)}`,
      detail: "é".repeat(300),
      recommended: index === 0,
    })),
  };
  for (let call = 0; call < 3; call++) await app.ask({ questions: Array(10).fill(heavy) });
  await endTurn();
  expect(app.chat()).toBeUndefined();
  expect(written().flatMap(({ decisions }) => decisions)).toHaveLength(30);
  for (const row of written())
    for (const index of row.decisions.keys())
      await change(row, index, { kind: "own", text: `a${"\u0001".repeat(5_000)}b` });
  expect(written().flatMap(({ decisions }) => decisions.map((it) => it.revision))).toEqual(
    Array(30).fill(1),
  );
});

test("only a person's message takes the place of a question", async () => {
  const { host, start } = createHost();
  const app = start();
  await app.follow();
  await app.ask({ questions: [PUBLISH] });
  host.clock += 1_000;
  // The accounts' resume after a limit, then Paseo's own after a restart, which has no id.
  host.messages.push({ id: pluginMessageId("accounts"), at: host.clock }, { at: host.clock });
  await app.runtime.turnStarted(app.paseo, "chat");
  expect(app.open()).toHaveLength(1);
  host.messages.push({ id: "theirs", at: host.clock });
  await app.runtime.turnStarted(app.paseo, "chat");
  expect(app.open()).toEqual([]);
});

test("a message the user writes takes the place of untouched questions, an answer does not", async () => {
  const { host, start } = createHost();
  const app = start();
  await app.follow();
  await app.ask({ questions: [COLOR] });
  host.clock += 1_000;
  await app.ask({ questions: [NAME, PUBLISH], next: "write the tests" });
  await app.answer(NAME.question, { kind: "own", text: "Mimosa" });
  host.clock += 1_000;
  await app.answer(COLOR.question, first);
  await app.runtime.turnStarted(app.paseo, "chat");
  expect(app.open()).toHaveLength(1);
  expect(app.chat()!.sets[0]!.next).toBe("write the tests");

  await app.ask({ questions: [COLOR] });
  host.clock += 1_000;
  host.messages.push({ id: "theirs", at: host.clock });
  await app.runtime.turnStarted(app.paseo, "chat");
  expect(app.open().map(({ question }) => question.text)).toEqual([PUBLISH.question]);
  expect(app.chat()!.sets[0]!.next).toBeNull();
});

test("closing the last question sends the answers already given, or nothing", async () => {
  const { host, start } = createHost();
  const app = start();
  await app.follow();
  await app.ask({ questions: [COLOR, NAME] });
  await app.answer(COLOR.question, first);
  await app.dismiss(1);
  expect(host.received).toHaveLength(1);
  await app.ask({ questions: [NAME] });
  await app.dismiss(0);
  expect(host.received).toHaveLength(1);
  expect(app.chat()).toBeUndefined();
});

test("the next step waits for a click and starts once", async () => {
  const { host, start } = createHost();
  const app = start();
  await app.follow();
  await app.ask({ next: "write the tests" });
  expect(host.notified).toEqual([]);
  const target = { agentId: "chat", setId: app.chat()!.sets[0]!.id };
  await Promise.all([
    app.runtime.startNext(app.paseo, target),
    app.runtime.startNext(app.paseo, target),
  ]);
  expect(host.received.map(({ text }) => text)).toEqual([
    "Go on with your next step: write the tests",
  ]);
  expect(app.chat()).toBeUndefined();
});

test("an archived chat takes its questions with it, also when it left while the host was down", async () => {
  const { host, start } = createHost();
  const before = start();
  await before.follow();
  await before.ask({ questions: [COLOR] });
  host.agent.archivedAt = "2026-12-22T12:00:00Z";
  const after = start();
  await after.follow();
  expect(after.chat()).toBeDefined();
  await after.runtime.daemonStarted(after.paseo);
  await expect.poll(() => after.chat()).toBeUndefined();
});

function fromA1pa(text: string, more: Partial<QuestionToTake> = {}): QuestionToTake {
  const choice = (label: string, recommended: boolean) => ({ label, detail: "", recommended });
  const choices = [choice("Blue", false), choice("Green", true)];
  const question = { text, context: "", choices, multiple: false, blocks: true };
  return { question, answer: null, told: false, was: null, ...more };
}

test("questions brought from a1pa show once, and only what is written later replaces them", async () => {
  const { host, start } = createHost();
  const set = { id: "a1pa-1", askedAt: 100, next: null, questions: [fromA1pa("Which color?")] };
  // Said after the question, before the move.
  host.messages.push({ id: "before", at: 500 });
  const before = start(true);
  await before.follow();
  await before.runtime.take("chat", "workspace", set);
  await before.runtime.turnEnded(before.paseo, "chat");
  expect(before.open()).toHaveLength(1);
  expect(before.runtime.isAsking("chat")).toBe(true);
  expect([...host.received, ...host.notified]).toEqual([]);

  const after = start(true);
  await after.follow();
  await after.runtime.take("chat", "workspace", set);
  expect(after.open()).toHaveLength(1);
  await after.answer("Which color?", first);
  expect(host.received.map(({ text }) => text)).toEqual([
    "Answers to your questions:\n\n1. Which color?\nGreen",
  ]);
  await start().runtime.take("chat", "workspace", set);
  const last = start();
  await last.follow();
  expect(last.open()).toEqual([]);

  await last.runtime.take("chat", "workspace", { ...set, id: "a1pa-2" });
  host.messages.push({ id: "later", at: host.clock + 1 });
  await last.runtime.turnStarted(last.paseo, "chat");
  expect(last.open()).toEqual([]);
});

test("answers given in a1pa show with the question left, and leave with its answer", async () => {
  const { host, start } = createHost();
  const app = start();
  await app.follow();
  const questions = [
    fromA1pa("Which color?", { answer: { kind: "picked", choices: [0] } }),
    fromA1pa("Which font?", { answer: { kind: "picked", choices: [1] }, told: true }),
    fromA1pa("Which size?", { answer: { kind: "own", text: "Large" }, was: "Small" }),
    fromA1pa("Which name?"),
  ];
  await app.runtime.take("chat", "workspace", { id: "s", askedAt: 1, next: "Draw", questions });
  const [set] = app.chat()!.sets;
  expect(set!.open).toMatchObject([{ index: 3, question: { text: "Which name?" } }]);
  const given = set!.given.map(({ question, answer }) => answerWords(question, answer));
  expect(given).toEqual(["Blue", "Green", "Large"]);
  await app.answer("Which name?", first);
  expect(host.received.map(({ text }) => text)).toEqual([
    "Answers to your questions:\n\n1. Which color?\nBlue\n\n2. Which size?\nIn my own words: Large (my answer changes: it was Small)\n\n3. Which name?\nGreen",
  ]);
  expect(app.chat()).toBeUndefined();

  const unreadable = [
    fromA1pa("Which color?", { answer: { kind: "picked", choices: [] } }),
    fromA1pa("Which name?"),
  ];
  const other = { id: "t", askedAt: 1, next: null, questions: unreadable };
  await expect(app.runtime.take("chat", "workspace", other)).rejects.toThrow();
  expect(app.chat()).toBeUndefined();
});

test("back to a1pa, its questions leave and those asked here stay", async () => {
  const { start } = createHost();
  const app = start();
  await app.follow();
  await app.ask({ questions: [NAME] });
  const set = { askedAt: 1, next: null, questions: [fromA1pa("Which color?")] };
  await app.runtime.take("chat", "workspace", { ...set, id: "first" });
  await app.runtime.giveBack(["chat"]);
  await app.runtime.take("chat", "workspace", { ...set, id: "second" });
  expect(app.open().map(({ question }) => question.text)).toEqual(["Which name?", "Which color?"]);
});
