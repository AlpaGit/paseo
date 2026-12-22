import type { PluginHostProps } from "@getpaseo/plugin/client";
import { useMemo } from "react";
import { StyleSheet } from "react-native";

export type Theme = PluginHostProps["theme"];

function createStyles({ colors, fontSize }: Theme) {
  const base = fontSize?.base ?? 14;
  return StyleSheet.create({
    progress: { paddingHorizontal: 16, paddingBottom: 16 },
    track: { height: 4, borderRadius: 2, overflow: "hidden", backgroundColor: colors.border },
    fill: { height: 4, borderRadius: 2, backgroundColor: colors.foregroundMuted },
    row: { paddingVertical: 12, gap: 16 },
    block: { gap: 4 },
    title: { color: colors.foreground, fontSize: base },
    muted: { color: colors.foregroundMuted, fontSize: base, lineHeight: base * 1.5 },
  });
}

export function useStyles(theme: Theme) {
  return useMemo(() => createStyles(theme), [theme]);
}
