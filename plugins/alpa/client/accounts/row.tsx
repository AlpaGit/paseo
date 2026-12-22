import { useTranslation } from "@getpaseo/plugin/client";
import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import type { RowAccount, SwitchRow } from "../../shared/accounts/contracts.js";
import { accountName, shortTime, windowName } from "./format.js";
import { messages } from "./messages.js";
import { useStyles } from "./styles.js";

/** The line that says where the conversation went, from where, and why. */
export function SwitchRowView({ item, theme, timestamp }: PluginTimelineItemProps<SwitchRow>) {
  const { t, locale } = useTranslation(messages);
  const styles = useStyles(theme);
  const row = item.data;
  const name = (account: RowAccount | null) =>
    account ? accountName(account, t("defaultName")) : "";
  const time = row.until === null ? "" : shortTime(row.until, locale, timestamp.getTime());
  const from = name(row.from);

  function reason(): string {
    if (row.reason === "manual") return t("rowReasonManual");
    if (row.reason === "removed_at_work") return t("rowReasonRemovedAtWork");
    if (row.reason === "removed") return t("rowReasonRemoved");
    if (row.reason === "reset") return t("rowReasonReset");
    if (row.reason === "limit" || !row.window) return t("rowReasonLimit");
    return t("rowReasonWindow", {
      percent: Math.round(row.window.usedPct),
      window: windowName(row.window, t),
      threshold: row.threshold ?? 100,
    });
  }

  function sentence(): string {
    switch (row.event) {
      case "moved":
        return t("rowMoved", { from, to: name(row.to), reason: reason() });
      case "waiting":
        return t("rowWaiting", { from, time });
      case "blocked":
        return t("rowBlocked", { from, time });
      case "session_refused":
        return t("rowSessionRefused", { from });
      case "new_session":
        return t("rowNewSession", { to: name(row.to) });
    }
  }

  return (
    <View style={styles.row}>
      <Text selectable style={styles.muted}>
        {sentence()}
      </Text>
    </View>
  );
}
