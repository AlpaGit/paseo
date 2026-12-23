import type { PluginHostProps } from "@getpaseo/plugin/client";
import { useMemo } from "react";
import { StyleSheet } from "react-native";

export type Theme = PluginHostProps["theme"];

export function useStyles({ colors }: Theme) {
  return useMemo(
    () =>
      StyleSheet.create({
        progress: { paddingHorizontal: 16, paddingBottom: 16 },
        track: { height: 4, borderRadius: 2, overflow: "hidden", backgroundColor: colors.border },
        fill: { height: 4, borderRadius: 2, backgroundColor: colors.foregroundMuted },
      }),
    [colors],
  );
}
