import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useCallback } from "react";
import { Pressable, Text, View } from "react-native";
import { stopWaiting, type RowAccount, type SwitchRow } from "../../shared/accounts/contracts.js";
import { accountName, shortTime, windowName } from "./format.js";
import { messages } from "./messages.js";
import { useStyles } from "./styles.js";

const CAUSES = {
  network: "causeNetwork",
  busy: "causeBusy",
  server: "causeServer",
  process: "causeProcess",
} as const;
const ENDED = { resumed: "endResumed", stopped: "endStopped", over: "endOver" } as const;

/** The line that says where the conversation went, from where, and why. */
export function SwitchRowView({
  item,
  agentId,
  theme,
  timestamp,
}: PluginTimelineItemProps<SwitchRow>) {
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

  /** What stopped the turn, then what becomes of it. */
  function waiting(): string {
    const what =
      row.event === "waiting" ? t("rowWaited", { from }) : t(CAUSES[row.cause ?? "server"]);
    if (row.event === "gave_up") return `${what} ${t("rowGaveUp", { max: row.tries?.max ?? 0 })}`;
    if (row.wait !== null && row.wait !== "open") return `${what} ${t(ENDED[row.wait])}`.trim();
    if (row.event === "waiting") return t("rowWaiting", { from, time });
    const { next = 1, max = 1 } = row.tries ?? {};
    return `${what} ${t("rowRetrying", { time, next, max })}`;
  }

  function sentence(): string {
    switch (row.event) {
      case "moved":
        return t("rowMoved", { from, to: name(row.to), reason: reason() });
      case "waiting":
      case "retrying":
      case "gave_up":
        return waiting();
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
      {row.wait === "open" ? <StopWaiting agentId={agentId} theme={theme} /> : null}
    </View>
  );
}

function StopWaiting({ agentId, theme }: Pick<PluginTimelineItemProps, "agentId" | "theme">) {
  const { t } = useTranslation(messages);
  const styles = useStyles(theme);
  const stop = useRpc(stopWaiting);
  const toast = useToast();
  // The host rewrites the line, which then no longer offers this.
  const press = useCallback(() => {
    void stop({ agentId }).catch((error: unknown) =>
      toast.error(error instanceof Error ? error.message : String(error)),
    );
  }, [agentId, stop, toast]);
  return (
    <Pressable accessibilityRole="button" onPress={press} hitSlop={8} style={styles.rowAction}>
      <Text style={styles.rowActionText}>{t("stopWaiting")}</Text>
    </Pressable>
  );
}
