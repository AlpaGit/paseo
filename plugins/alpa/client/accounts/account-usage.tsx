import { useTranslation } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import type { AccountView, UsageWindow } from "../../shared/accounts/contracts.js";
import { scopeBinds, windowScope } from "../../shared/accounts/names.js";
import { shortTime } from "./format.js";
import { Gauge } from "./gauge.js";
import { messages } from "./messages.js";
import { useStyles, type Theme } from "./styles.js";

const STALE_MS = 60 * 60_000;
const MAIN_WINDOW = /^(?:(?:gemini|3p)-)?(?:five_hour|5h|weekly)$/;

/** The 5-hour and weekly windows, those `model` counts in when one is named, by group of models. */
function windowGroups(
  windows: readonly UsageWindow[],
  model: string | null | undefined,
): Map<string | null, UsageWindow[]> {
  const main = windows.filter(({ id }) => MAIN_WINDOW.test(id));
  const binding = model ? main.filter(({ id }) => scopeBinds(windowScope(id), model)) : main;
  const candidates = binding.length > 0 ? binding : main;
  const groups = new Map<string | null, UsageWindow[]>();
  for (const window of candidates.length > 0 ? candidates : windows.slice(0, 1)) {
    const scope = windowScope(window.id);
    groups.set(scope, [...(groups.get(scope) ?? []), window]);
  }
  return groups;
}

/** An account's gauges, or the one line that says why there is none. */
export function AccountUsage({
  account,
  model,
  theme,
}: {
  account: AccountView;
  /** Shows only what this model counts in: Google counts Gemini and the other models apart. */
  model?: string | null;
  theme: Theme;
}) {
  const { t, locale } = useTranslation(messages);
  const styles = useStyles(theme);
  if (account.state === "signed_out") return <Text style={styles.small}>{t("signedOut")}</Text>;
  const notes: string[] = [];
  if (account.limitedUntil !== null)
    notes.push(t("limitedUntil", { time: shortTime(account.limitedUntil, locale) }));
  if (account.state === "expired") notes.push(t("expired"));
  else if (account.state === "error") notes.push(t("usageError"));
  else if (account.windows.length === 0) notes.push(t("noUsage"));
  if (account.windows.length > 0 && account.readAt && Date.now() - account.readAt > STALE_MS)
    notes.push(t("readAt", { time: shortTime(account.readAt, locale) }));
  const groups = [...windowGroups(account.windows, model)];
  return (
    <View style={styles.usage}>
      {groups.map(([scope, windows]) => (
        <View key={scope ?? ""} style={styles.usage}>
          {groups.length > 1 ? (
            <Text style={styles.usageGroup}>
              {t(scope === "gemini" ? "groupGemini" : "groupOthers")}
            </Text>
          ) : null}
          {windows.map((window) => (
            <Gauge key={window.id} window={window} theme={theme} />
          ))}
        </View>
      ))}
      {notes.length > 0 ? <Text style={styles.small}>{notes.join(". ")}</Text> : null}
    </View>
  );
}
