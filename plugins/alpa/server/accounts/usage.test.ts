import { expect, test } from "vitest";
import type { HostUsage } from "./host.js";
import type { Reading } from "./store.js";
import { mergeReading } from "./usage.js";

const last: Reading = {
  key: "claude:one",
  email: "one@example.test",
  plan: "Max 5x",
  state: "ready",
  windows: [
    { id: "five_hour", label: "Session", usedPct: 40, resetsAt: 5, durationSeconds: 18_000 },
  ],
  readAt: 1,
};
const found = (entry: Partial<NonNullable<HostUsage>[number]>): HostUsage => [
  {
    sourceId: "claude",
    key: "claude:one",
    email: null,
    readAt: null,
    report: { status: "error" },
    ...entry,
  },
];

test("an expired token keeps the last numbers", () => {
  const reading = mergeReading(
    last,
    found({ key: "a-hash", report: { status: "unavailable" } }),
    "claude",
  );
  expect(reading).toEqual({ ...last, state: "expired" });
});

test("another person's login does not inherit them", () => {
  const reading = mergeReading(
    last,
    found({ key: "claude:two", email: "two@example.test", report: { status: "error" } }),
    "claude",
  );
  expect(reading).toMatchObject({ email: "two@example.test", windows: [], state: "error" });
});

test("no login found is signed out, no answer yet changes nothing", () => {
  expect(mergeReading(last, [], "claude").state).toBe("signed_out");
  expect(mergeReading(last, null, "claude")).toBe(last);
});
