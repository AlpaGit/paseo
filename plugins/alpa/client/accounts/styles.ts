import type { PluginHostProps } from "@getpaseo/plugin/client";
import { useMemo } from "react";
import { StyleSheet } from "react-native";

export type Theme = PluginHostProps["theme"];

function createStyles(theme: Theme, compact: boolean) {
  const { colors, fontSize } = theme;
  const base = fontSize?.base ?? 14;
  const small = {
    color: colors.foregroundMuted,
    fontSize: fontSize?.sm ?? 12,
    fontVariant: ["tabular-nums" as const],
  };
  const trigger = {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: compact ? 12 : 4,
    minHeight: compact ? 44 : 28,
    paddingHorizontal: compact ? 16 : 8,
    borderRadius: compact ? 16 : 14,
    backgroundColor: compact ? colors.surface1 : "transparent",
  };
  const option = { gap: 8, padding: 12, borderRadius: 10 };
  const fill = { height: 4, borderRadius: 2 };
  return StyleSheet.create({
    body: { color: colors.foreground, fontSize: base },
    muted: { color: colors.foregroundMuted, fontSize: base },
    small,
    trigger,
    triggerHovered: { ...trigger, backgroundColor: colors.surface2 },
    triggerTitle: { flex: 1, color: colors.foreground, fontSize: base },
    triggerValue: { color: colors.foregroundMuted, fontSize: base, maxWidth: compact ? 180 : 140 },
    dialog: { padding: compact ? 16 : 24, gap: 8 },
    hint: { color: colors.foregroundMuted, fontSize: base, paddingBottom: 8 },
    option,
    optionActive: { ...option, backgroundColor: colors.surface2 },
    optionDisabled: { ...option, opacity: 0.6 },
    optionTitle: { flexDirection: "row", alignItems: "center", gap: 8 },
    optionName: { flexShrink: 1, color: colors.foreground, fontSize: base },
    optionPlan: { flex: 1, color: colors.foregroundMuted, fontSize: base },
    manage: { alignSelf: "flex-start", paddingHorizontal: 12, paddingVertical: 12 },
    usage: { gap: 6 },
    usageGroup: { ...small, paddingTop: 2 },
    gauge: { flexDirection: "row", alignItems: "center", gap: 8 },
    gaugeName: { ...small, width: 56 },
    gaugeTrack: {
      flex: 1,
      height: 4,
      borderRadius: 2,
      overflow: "hidden",
      backgroundColor: colors.border,
    },
    gaugeFill: { ...fill, backgroundColor: colors.foregroundMuted },
    gaugeWarning: { ...fill, backgroundColor: colors.statusWarning },
    gaugeFull: { ...fill, backgroundColor: colors.statusDanger },
    gaugePercent: { ...small, width: 40, textAlign: "right" },
    gaugeReset: { ...small, width: 136, textAlign: "right" },
    row: { paddingVertical: 8, alignItems: "flex-start", gap: 4 },
    rowAction: { minHeight: 28, justifyContent: "center" },
    rowActionText: { color: colors.foreground, fontSize: base },
    settingsUsage: { paddingHorizontal: 16, paddingBottom: 14 },
    userCode: { color: colors.foreground, fontSize: 20, letterSpacing: 2 },
  });
}

/** Every style of the feature, made again only when the theme or the layout changes. */
export function useStyles(theme: Theme, compact = false) {
  return useMemo(() => createStyles(theme, compact), [theme, compact]);
}
