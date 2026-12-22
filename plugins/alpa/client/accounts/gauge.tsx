import { useTranslation } from "@getpaseo/plugin/client";
import { useMemo } from "react";
import { Text, View } from "react-native";
import type { UsageWindow } from "../../shared/accounts/contracts.js";
import { shortTime, windowName } from "./format.js";
import { messages } from "./messages.js";
import { useStyles, type Theme } from "./styles.js";

const WARNING_PCT = 80;
const FULL_PCT = 99;

/** One window of an account: its name, how full it is, when it empties. */
export function Gauge({ window, theme }: { window: UsageWindow; theme: Theme }) {
  const { t, locale } = useTranslation(messages);
  const styles = useStyles(theme);
  const elapsed = window.resetsAt !== null && window.resetsAt <= Date.now();
  const percent = elapsed ? 0 : Math.min(100, Math.max(0, Math.round(window.usedPct)));
  const fill = useMemo(() => {
    const width = { width: `${percent}%` as const };
    if (percent >= FULL_PCT) return [styles.gaugeFull, width];
    return [percent >= WARNING_PCT ? styles.gaugeWarning : styles.gaugeFill, width];
  }, [percent, styles]);
  const reset =
    window.resetsAt === null || elapsed
      ? ""
      : t("resetsAt", { time: shortTime(window.resetsAt, locale) });
  return (
    <View style={styles.gauge}>
      <Text style={styles.gaugeName} numberOfLines={1}>
        {windowName(window, t)}
      </Text>
      <View style={styles.gaugeTrack}>
        <View style={fill} />
      </View>
      <Text style={styles.gaugePercent}>{t("used", { percent })}</Text>
      <Text style={styles.gaugeReset} numberOfLines={1}>
        {reset}
      </Text>
    </View>
  );
}
