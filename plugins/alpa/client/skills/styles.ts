import type { PluginHostProps } from "@getpaseo/plugin/client";
import { useMemo } from "react";
import { StyleSheet } from "react-native";

export type Theme = PluginHostProps["theme"];

function createStyles({ colors, fontSize }: Theme, compact: boolean) {
  const base = fontSize?.base ?? 14;
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.surface0 },
    screenBody: {
      width: "100%",
      maxWidth: 720,
      alignSelf: "center",
      padding: compact ? 16 : 32,
    },
    footer: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
    editor: {
      flex: 1,
      minHeight: compact ? 240 : 400,
      padding: 16,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface1,
      color: colors.foreground,
      fontSize: base,
      lineHeight: Math.round(base * 1.6),
      textAlignVertical: "top",
    },
    editing: { flex: 1, minHeight: 0, gap: 16, padding: compact ? 16 : 24 },
    error: { color: colors.statusDanger, fontSize: base },
  });
}

export function useStyles(theme: Theme, compact: boolean) {
  return useMemo(() => createStyles(theme, compact), [theme, compact]);
}
