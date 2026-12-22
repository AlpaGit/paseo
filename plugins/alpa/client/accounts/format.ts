import type { AccountView, RowAccount, UsageWindow } from "../../shared/accounts/contracts.js";
import { KIND_LABEL } from "../../shared/accounts/names.js";

const DAY_MS = 86_400_000;

/** "18:40" within the day, "Fri 18:40" within the week, a date beyond. */
export function shortTime(at: number, locale: string, now = Date.now()): string {
  const distance = Math.abs(at - now);
  return new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    ...(distance > DAY_MS * 0.75 ? { weekday: "short" } : {}),
    ...(distance > DAY_MS * 6 ? { day: "numeric", month: "short" } : {}),
  }).format(at);
}

export function accountName(
  account: Pick<AccountView, "name" | "email"> & { kind: RowAccount["kind"] },
  fallback: string,
): string {
  return account.name ?? account.email ?? `${KIND_LABEL[account.kind]}, ${fallback}`;
}

export function windowName(
  window: Pick<UsageWindow, "id" | "label">,
  t: (key: "window5h" | "windowWeek") => string,
): string {
  const period = window.id.replace(/^(?:gemini|3p)-/, "");
  if (period === "five_hour" || period === "5h") return t("window5h");
  return period === "weekly" ? t("windowWeek") : window.label;
}
