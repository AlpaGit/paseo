import { expect, test } from "vitest";
import { cadenceWords } from "./cadence.js";

test("a daily and a weekly time read as words, in the reader's language", () => {
  expect(cadenceWords({ cron: "30 9 * * *" }, "fr")).toEqual({
    key: "everyDay",
    values: { time: "09:30" },
  });
  expect(cadenceWords({ cron: "0 17 * * 5" }, "fr")).toEqual({
    key: "everyWeekday",
    values: { day: "vendredi", time: "17:00" },
  });
  expect(cadenceWords({ cron: "0 9 * * 7" }, "en")).toMatchObject({ values: { day: "Sunday" } });
});

test("whole hours are hours, and any other cron line is shown as it is", () => {
  expect(cadenceWords({ minutes: 120 }, "fr")).toEqual({ key: "everyHours", values: { count: 2 } });
  expect(cadenceWords({ minutes: 90 }, "fr")).toMatchObject({ key: "everyMinutes" });
  expect(cadenceWords({ cron: "*/5 * * * *" }, "fr")).toMatchObject({ key: "everyCron" });
});
