import { expect, test } from "vitest";
import type { Gap, Message } from "./format.js";
import { HistoryWriter, type Entry } from "./timeline.js";
import { OPEN_CHAT } from "./tool-calls.js";

const AT = Date.parse("2026-12-01T10:00:00.000Z");

async function write(messages: (Omit<Message, "at"> | Gap)[]): Promise<Entry[]> {
  const writer = new HistoryWriter({
    provider: "claude",
    limits: OPEN_CHAT,
    agentIdOf: (id) => `agent-${id}`,
    images: async (ids) =>
      ids.map((id) => ({ id, fileName: "a.png", mimeType: "image/png", size: 1, path: `/${id}` })),
  });
  const entries: Entry[] = [];
  for (const message of messages) {
    entries.push(...(await writer.read("lost" in message ? message : { ...message, at: AT })));
  }
  return [...entries, ...writer.end()];
}

test("a turn keeps its order, each result in the row of its call", async () => {
  const entries = await write([
    { i: 0, kind: "user", text: "Fix it", images: ["pic"] },
    { i: 1, kind: "tool", text: 'Bash {"command":"one"}' },
    { i: 2, kind: "tool", text: 'Bash {"command":"two"}' },
    { i: 3, kind: "a1pa", text: "Meanwhile" },
    { i: 4, kind: "echo", text: "first" },
    { i: 5, kind: "echo", text: "error: exit code 1\nsecond" },
    { i: 6, kind: "a1pa", text: "Done" },
    { i: 7, kind: "user", text: "Thanks" },
  ]);
  expect(entries.map(({ item, turnId }) => [item.type, turnId])).toEqual([
    ["user_message", "a1pa-0"],
    ["tool_call", "a1pa-0"],
    ["tool_call", "a1pa-0"],
    ["assistant_message", "a1pa-0"],
    ["assistant_message", "a1pa-0"],
    ["user_message", "a1pa-7"],
  ]);
  expect(entries[0]?.item).toMatchObject({ text: "Fix it", images: [{ path: "/pic" }] });
  expect(entries[1]?.item).toMatchObject({
    callId: "a1pa-1",
    status: "completed",
    detail: { command: "one", output: "first" },
  });
  expect(entries[2]?.item).toMatchObject({
    callId: "a1pa-2",
    status: "failed",
    error: "error: exit code 1",
  });
  expect(entries[0]?.timestamp).toBe("2026-12-01T10:00:00.000Z");
});

test("a call its turn left without a result is shown as cut short", async () => {
  const entries = await write([
    { i: 0, kind: "user", text: "Go" },
    { i: 1, kind: "tool", text: 'Bash {"command":"sleep"}' },
    { i: 2, kind: "user", text: "Stop" },
    { i: 3, kind: "echo", text: "a late result" },
  ]);
  expect(entries.map(({ item }) => item.type)).toEqual([
    "user_message",
    "tool_call",
    "user_message",
  ]);
  expect(entries[1]?.item).toMatchObject({ status: "canceled" });
});

test("another chat's message names its agent here, and a1pa's own reports do not", async () => {
  const [message, report] = await write([
    { i: 0, kind: "work", text: "[Parser] Chat 0123456789abcdef says:\nIt is done." },
    { i: 1, kind: "work", text: "[Wake ci] This chat's wake-up is due." },
  ]);
  expect(message?.item).toMatchObject({
    name: "agent_message",
    agentMessage: { sender: { id: "agent-0123456789abcdef", title: "Parser" } },
  });
  expect(report?.item).toMatchObject({
    name: "a1pa",
    detail: { type: "plain_text", label: "Wake ci", text: "This chat's wake-up is due." },
  });
});

test("pages lost on a1pa's disk are said in their place", async () => {
  const entries = await write([
    { i: 0, kind: "user", text: "Hello" },
    { i: 1, lost: 3 },
    { i: 4, kind: "a1pa", text: "Bye" },
  ]);
  expect(entries[1]?.item).toMatchObject({ type: "notification", level: "warning" });
  expect(entries).toHaveLength(3);
});
