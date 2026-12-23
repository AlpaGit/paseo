import { expect, test } from "vitest";
import type { UsageWindow } from "../../shared/accounts/contracts.js";
import {
  bindingWindows,
  fullUntil,
  pickAfterLimit,
  pickBeforeLimit,
  standing,
  windowThreshold,
  type Candidate,
} from "./policy.js";

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const settings = { auto: true, threshold: 90, weekThreshold: null };

function fiveHours(usedPct: number, resetsAt: number | null = NOW + HOUR): UsageWindow {
  return { id: "five_hour", label: "Session", usedPct, resetsAt, durationSeconds: 18_000 };
}
function week(usedPct: number): UsageWindow {
  return {
    id: "weekly",
    label: "Weekly",
    usedPct,
    resetsAt: NOW + 50 * HOUR,
    durationSeconds: 604_800,
  };
}
function account(
  id: string,
  windows: UsageWindow[] | null,
  over: Partial<Candidate> = {},
): Candidate {
  return {
    id,
    key: id,
    signedIn: true,
    manualOnly: false,
    limitedUntil: null,
    windows,
    readAt: NOW,
    ...over,
  };
}
function pick(
  choose: typeof pickAfterLimit,
  current: Candidate,
  others: Candidate[],
  over: Partial<Parameters<typeof pickAfterLimit>[0]> = {},
) {
  return (
    choose({ candidates: [current, ...others], current, model: null, settings, now: NOW, ...over })
      ?.id ?? null
  );
}

test("a chat stays under its threshold and leaves past it for the account with the most room", () => {
  const others = [account("b", [fiveHours(60)]), account("c", [fiveHours(20)])];
  expect(pick(pickBeforeLimit, account("a", [fiveHours(93)]), others)).toBe("c");
  expect(pick(pickBeforeLimit, account("a", [fiveHours(89)]), others)).toBeNull();
});

test("the fullest window decides, with the weekly threshold of its own", () => {
  const current = account("a", [fiveHours(10), week(93)]);
  const others = [account("b", [fiveHours(10)])];
  expect(pick(pickBeforeLimit, current, others)).toBe("b");
  expect(
    pick(pickBeforeLimit, current, others, { settings: { ...settings, weekThreshold: 95 } }),
  ).toBeNull();
});

test("two busy accounts do not trade a chat", () => {
  expect(
    pick(pickBeforeLimit, account("a", [fiveHours(92)]), [account("b", [fiveHours(85)])]),
  ).toBeNull();
});

test("an early move needs recent numbers, a limit does not", () => {
  const stale = account("b", [fiveHours(5)], { readAt: NOW - 2 * HOUR });
  const unread = account("c", null, { readAt: null });
  expect(pick(pickBeforeLimit, account("a", [fiveHours(95)]), [stale, unread])).toBeNull();
  expect(pick(pickAfterLimit, account("a", [fiveHours(100)]), [stale, unread])).toBe("b");
  expect(pick(pickAfterLimit, account("a", [fiveHours(100)]), [unread])).toBe("c");
});

test("never goes to an account signed out, kept for hand, limited, tried, full, or the same subscription", () => {
  const current = account("a", [fiveHours(100)]);
  const free = [fiveHours(0)];
  const unusable = [
    account("out", free, { signedIn: false }),
    account("hand", free, { manualOnly: true }),
    account("limited", free, { limitedUntil: NOW + 1 }),
    account("tried", free),
    account("full", [fiveHours(100)]),
    account("twin", free, { key: "a" }),
  ];
  expect(pick(pickAfterLimit, current, unusable, { tried: new Set(["tried"]) })).toBeNull();
});

test("a window past its reset is empty", () => {
  expect(standing([fiveHours(100, NOW - 1)], null, settings, NOW)).toMatchObject({
    room: 100,
    overThreshold: false,
  });
});

test("a model's own limit binds only that model", () => {
  const opus = { ...week(100), id: "weekly_model_opus" };
  expect(bindingWindows([opus], "claude-opus-5-6", NOW)).toHaveLength(1);
  expect(bindingWindows([opus], "claude-sonnet-5-6", NOW)).toEqual([]);
  const spark = { ...fiveHours(100), id: "limit:GPT-6%20Spark:five_hour" };
  expect(bindingWindows([spark], "gpt-6-spark", NOW)).toHaveLength(1);
  expect(bindingWindows([spark], "gpt-6-sol", NOW)).toEqual([]);
});

test("Google's two groups of models are judged apart", () => {
  const gemini = { ...fiveHours(100), id: "gemini-5h" };
  const others = { ...fiveHours(10), id: "3p-5h" };
  const windows = [gemini, others];
  expect(bindingWindows(windows, "gemini-4-neon", NOW)).toEqual([gemini]);
  expect(bindingWindows(windows, "claude-opus-5-5", NOW)).toEqual([others]);
});

test("an account answers again once its last full window has reset", () => {
  expect(fullUntil([fiveHours(100), week(100)], null, NOW)).toBe(NOW + 50 * HOUR);
  expect(fullUntil([fiveHours(100), week(40)], null, NOW)).toBe(NOW + HOUR);
  expect(fullUntil([fiveHours(80)], null, NOW)).toBeNull();
});

test("an account's own threshold holds for it alone, and for its week when none is set", () => {
  const own = account("now", [fiveHours(75)], { threshold: 70 });
  const roomy = account("free", [fiveHours(5)]);
  expect(pick(pickBeforeLimit, own, [roomy])).toBe("free");
  expect(pick(pickBeforeLimit, { ...own, threshold: undefined }, [roomy])).toBeNull();
  expect(windowThreshold(week(0), { ...settings, weekThreshold: null }, 70)).toBe(70);
  expect(windowThreshold(week(0), { ...settings, weekThreshold: 95 }, 70)).toBe(95);
});
