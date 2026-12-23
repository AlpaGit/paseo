import type { PluginHostProps } from "@getpaseo/plugin/client";
import { useMemo } from "react";
import { StyleSheet } from "react-native";

export type Theme = PluginHostProps["theme"];

export function useStyles({ colors, fontSize }: Theme, compact = false) {
  return useMemo(
    () =>
      StyleSheet.create({
        progress: { paddingHorizontal: 16, paddingBottom: 16 },
        track: { height: 4, borderRadius: 2, overflow: "hidden", backgroundColor: colors.border },
        // As Paseo's own buttons, in the accent.
        main: {
          minHeight: compact ? 44 : 32,
          justifyContent: "center",
          paddingHorizontal: 16,
          borderRadius: 22,
          backgroundColor: colors.accent,
        },
        mainText: {
          color: colors.accentForeground,
          fontSize: fontSize?.base ?? 14,
          fontWeight: "500",
        },
        fill: { height: 4, borderRadius: 2, backgroundColor: colors.foregroundMuted },
      }),
    [colors, compact, fontSize],
  );
}
