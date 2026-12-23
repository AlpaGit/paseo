import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Reviewers } from "./reviewer.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const LIMIT = "You've hit your weekly limit · resets Monday";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** The reviewers of one chat; the accounts say in `waits` which of them they resume, and when. */
function start(models: (string | null)[]) {
  const asked: { id: string; provider: string }[] = [];
  const waits: Record<string, { until: number }> = {};
  const chat = { provider: "claude", model: "opus", cwd: "/", status: "idle" };
  const paseo = {
    agents: {
      ref: () => ({
        refresh: async () => ({ agent: chat }),
        archive: async () => undefined,
        timeline: {
          refetch: async () => ({ entries: [{ item: { type: "assistant_message", text: "ok" } }] }),
        },
      }),
      async create({ agentId, config }: { agentId: string; config: { provider: string } }) {
        asked.push({ id: agentId, provider: config.provider });
      },
    },
    providers: { snapshot: async () => ({ entries: [] }) },
  } as never;
  const reviewers = new Reviewers({ waits: async () => waits, log: () => undefined });
  let answer: unknown;
  void reviewers
    .review(paseo, {
      agentId: "chat",
      models,
      title: "",
      prompt: "",
      read: (reply) => reply,
      again: "",
      signal: new AbortController().signal,
      onStart: () => undefined,
      onDelay: () => undefined,
    })
    .then((given) => (answer = given));
  const ends = (outcome: object) =>
    reviewers.turnEnded(paseo, {
      agent: { id: asked.at(-1)!.id, provider: "claude" },
      outcome,
    } as never);
  return {
    asked,
    answer: () => answer,
    isLimited(until?: number) {
      if (until !== undefined) waits[asked.at(-1)!.id] = { until };
      ends({ kind: "failed", error: { message: LIMIT } });
    },
    answers: () => ends({ kind: "completed" }),
  };
}

test("a limit of days on the chosen model hands the review to the chat's own", async () => {
  const chat = start(["claude/fable", null]);
  await vi.advanceTimersByTimeAsync(0);
  chat.isLimited(Date.now() + 3 * DAY);
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect(chat.asked.map(({ provider }) => provider)).toEqual(["claude/fable", "claude/opus"]);
  chat.answers();
  await vi.advanceTimersByTimeAsync(0);
  expect(chat.answer()).toMatchObject({ result: "ok" });
});

test("the last model is waited for as long as the accounts resume it, and no longer", async () => {
  const chat = start([null]);
  await vi.advanceTimersByTimeAsync(0);
  chat.isLimited(Date.now() + 40 * DAY);
  await vi.advanceTimersByTimeAsync(39 * DAY);
  expect(chat.answer()).toBeUndefined();
  chat.answers();
  await vi.advanceTimersByTimeAsync(0);
  expect(chat.answer()).toMatchObject({ result: "ok" });

  const given = start([null]);
  await vi.advanceTimersByTimeAsync(0);
  given.isLimited();
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect(given.answer()).toEqual({ failure: LIMIT });
});
