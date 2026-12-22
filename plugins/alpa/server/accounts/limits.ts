// The message patterns and the zoned clock come from ZeroSub (https://github.com/kapybara-org/zerosub)
// through paseo-claude-codex-accounts (https://github.com/kevguy/paseo-claude-codex-accounts), both
// MIT. See plugins/alpa/THIRD_PARTY_NOTICES.md.
import type { AccountKind } from "../../shared/accounts/contracts.js";
import { scopeBinds } from "../../shared/accounts/names.js";

const CLAUDE = [
  /^You['’]ve hit your (?:5-hour |session |weekly |Opus |Sonnet |Fable |Haiku |fast )?limit(?=\s*(?:·|\.|$|for this week\b))/i,
  /^You['’]ve reached your (?:Fable|Opus|Sonnet|Haiku)(?: [\w.]{1,16})? limit(?=\s*(?:·|\.|$|for this week\b))/i,
  /^You['’]ve hit your (?:usage limit|usage credit limit|team['’]s (?:shared|pooled group) budget|(?:monthly|individual) spend limit|individual usage limit|(?:org|channel)['’]s monthly (?:usage|spend) limit)(?=\s*(?:·|\.|$))/i,
  /^You['’]re out of (?:usage credits|extra usage)(?=\s*(?:·|\.|$))/i,
  /^(?:Your org is out of usage\s*·|Usage is paused for your organization\.)/i,
  /Claude AI usage limit reached\|\d{9,}/i,
];
const CODEX = [
  /^You['’]ve (?:hit|reached) your usage limit\b/i,
  /^Your workspace is out of credits\b/i,
  /^You hit your spend cap\b/i,
  /^The usage limit has been reached\b/i,
  /"type"\s*:\s*"usage_limit_reached"/i,
];

/** As agy 1.6.2 writes Google's refusal, and as Antigravity's IDE server does. */
const GOOGLE = [/^You have exhausted your (?:quota|capacity)\b/i, /^Usage Limit Reached\b/i];
const PATTERNS: Record<AccountKind, readonly RegExp[]> = {
  claude: CLAUDE,
  codex: CODEX,
  google: GOOGLE,
};

/** Whether a failed turn's message says the plan is used up. Throttling and overload do not. */
export function isLimitMessage(kind: AccountKind, message: string): boolean {
  const text = message.trim();
  return PATTERNS[kind].some((pattern) => pattern.test(text));
}

/** What a limit leaves usable: null binds the whole account, see `windowScope`. */
export function limitScope(
  kind: AccountKind,
  model: string | null,
  message: string,
): string | null {
  if (kind === "google") return model && scopeBinds("3p", model) ? "3p" : "gemini";
  const family = /\byour (opus|sonnet|fable|haiku)\b/i.exec(message);
  return family ? family[1]!.toLowerCase() : null;
}

/** The model's reasoning is signed for one account: what a provider answers when it is not this one. */
export function isForeignSessionMessage(message: string): boolean {
  return (
    /thought[ _]?signature/i.test(message) ||
    /invalid_encrypted_content/i.test(message) ||
    /encrypted content\b[\s\S]*\b(?:could not be (?:verified|decrypted)|did not match)/i.test(
      message,
    )
  );
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** When the message says the limit resets, or null when it does not say or cannot be believed. */
export function parseReset(
  text: string,
  now: number,
  localZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): number | null {
  const at = parseInstant(text, now, localZone);
  return at !== null && at > now && at - now <= 8 * DAY ? at : null;
}

function parseInstant(text: string, now: number, localZone: string): number | null {
  const epoch = /(?:limit reached\||\breset(?:s)? at\s*[:=]?\s*)(\d{9,13})\b/i.exec(text);
  if (epoch) {
    const value = Number(epoch[1]);
    return value < 100_000_000_000 ? value * 1000 : value;
  }
  const delay = parseDelay(text);
  return delay === null ? parseClock(text, now, localZone) : now + delay;
}

/** "try again in 2 days 3 hours", "resets in 40 minutes", "reset after 2h13m5s". */
function parseDelay(text: string): number | null {
  const found =
    /(?:try again in|resets? (?:in|after))\s+(?:(\d+)\s*d(?:ays?)?,?\s*)?(?:(\d+)\s*h(?:ours?)?,?\s*)?(?:(\d+)\s*m(?:in(?:ute)?s?)?\b,?\s*|(\d+)m(?=\d))?(?:([\d.]+)\s*s(?:ec(?:ond)?s?)?\b)?/i.exec(
      text,
    );
  const [days, hours, minutes, packedMinutes, seconds] = (found?.slice(1) ?? []).map(Number);
  const parts = [
    days! * DAY,
    hours! * HOUR,
    minutes! * 60_000,
    packedMinutes! * 60_000,
    seconds! * 1000,
  ];
  const known = parts.filter((part) => !Number.isNaN(part));
  return known.length > 0 ? known.reduce((total, part) => total + part, 0) : null;
}

function parseClock(text: string, now: number, localZone: string): number | null {
  const clock =
    /(?:resets?\s+(?:at\s+)?|try again at\s+)(?:([a-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?,?\s*(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?(?:\s*\(([^)]+)\))?/i.exec(
      text,
    );
  if (!clock) return null;
  const [, monthName, day, year, hour, minute, meridiem, zoneName] = clock;
  const month = monthName ? MONTHS.indexOf(monthName.slice(0, 3).toLowerCase()) : null;
  if (month === -1 || Number(hour) < 1 || Number(hour) > 12) return null;
  const zone = zoneName ? validZone(zoneName.trim()) : localZone;
  if (!zone) return null;
  const today = zonedParts(now, zone);
  const at = (years: number, months: number, days: number) =>
    zonedInstant(
      [
        years,
        months,
        days,
        (Number(hour) % 12) + (meridiem!.toLowerCase() === "p" ? 12 : 0),
        Number(minute ?? 0),
      ],
      zone,
    );
  if (month !== null) {
    const instant = at(year ? Number(year) : today.year, month, Number(day));
    return !year && instant <= now ? at(today.year + 1, month, Number(day)) : instant;
  }
  const instant = at(today.year, today.month, today.day);
  if (instant > now) return instant;
  // A bare time most of a day away has probably just passed, on a clock slightly off ours.
  const tomorrow = at(today.year, today.month, today.day + 1);
  return tomorrow - now <= 20 * HOUR ? tomorrow : null;
}

function validZone(zone: string): string | null {
  try {
    return new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

function zonedParts(instant: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return {
    year: get("year"),
    month: get("month") - 1,
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
  };
}

/** The instant a wall clock shows these parts, found by correcting for the zone's offset there. */
function zonedInstant(parts: [number, number, number, number, number], timeZone: string): number {
  const wall = Date.UTC(...parts);
  let guess = wall;
  for (let attempt = 0; attempt < 3; attempt++) {
    const seen = zonedParts(guess, timeZone);
    const drift = wall - Date.UTC(seen.year, seen.month, seen.day, seen.hour, seen.minute);
    if (drift === 0) break;
    guess += drift;
  }
  return guess;
}
