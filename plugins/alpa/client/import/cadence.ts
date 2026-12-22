import type { Timer } from "../../shared/import/contracts.js";

export type CadenceWords =
  | { key: "everyMinutes" | "everyHours"; values: { count: number } }
  | { key: "everyDay"; values: { time: string } }
  | { key: "everyWeekday"; values: { day: string; time: string } }
  | { key: "everyCron"; values: { cron: string } };

/** A Sunday, from which a cron line's day of the week is counted. */
const SUNDAY = Date.UTC(2026, 0, 4);
const DAY_MS = 86_400_000;

/** When a timer runs, in words for the two shapes a1pa writes from words, as its cron line else. */
export function cadenceWords(cadence: Timer["cadence"], locale: string): CadenceWords {
  if ("minutes" in cadence) {
    const hours = cadence.minutes / 60;
    return Number.isInteger(hours)
      ? { key: "everyHours", values: { count: hours } }
      : { key: "everyMinutes", values: { count: cadence.minutes } };
  }
  const { cron } = cadence;
  const [, minute, hour, weekday] = /^(\d{1,2}) (\d{1,2}) \* \* (\*|[0-7])$/u.exec(cron) ?? [];
  if (minute === undefined || hour === undefined || weekday === undefined) {
    return { key: "everyCron", values: { cron } };
  }
  const at = SUNDAY + (Number(hour) * 60 + Number(minute)) * 60_000;
  const time = new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone: "UTC" }).format(at);
  if (weekday === "*") return { key: "everyDay", values: { time } };
  const day = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(
    SUNDAY + (Number(weekday) % 7) * DAY_MS,
  );
  return { key: "everyWeekday", values: { day, time } };
}
