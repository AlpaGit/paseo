import type { PluginHostProps } from "@getpaseo/plugin/client";
import { useMemo } from "react";
import { StyleSheet } from "react-native";

export type Theme = PluginHostProps["theme"];

function createStyles(theme: Theme, compact: boolean) {
  const { colors, fontSize } = theme;
  const base = fontSize?.base ?? 14;
  const text = { color: colors.foreground, fontSize: base, lineHeight: Math.round(base * 1.5) };
  const muted = { ...text, color: colors.foregroundMuted };
  return StyleSheet.create({
    text,
    muted,
    strong: { ...text, fontWeight: "500" },
    popover: { gap: 12, padding: 16 },
    panel: { gap: 12 },
    words: { gap: 4 },
    objective: { maxHeight: compact ? 220 : 180 },
    buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    screen: { flex: 1, backgroundColor: colors.surface0 },
    screenBody: {
      width: "100%",
      maxWidth: 720,
      alignSelf: "center",
      gap: 32,
      padding: compact ? 16 : 32,
    },
    card: {
      gap: 16,
      padding: 16,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface1,
    },
    input: {
      minHeight: 120,
      maxHeight: 320,
      padding: 12,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface0,
      color: colors.foreground,
      fontSize: compact ? Math.max(base, 16) : base,
      textAlignVertical: "top",
    },
    line: { gap: 4, paddingVertical: 8 },
    lineHead: { flexDirection: "row", gap: 8 },
    // As tall as the first line of text, whatever the number of lines beside it.
    lineIcon: { height: text.lineHeight, justifyContent: "center" },
    lineText: { ...text, flex: 1, minWidth: 0 },
    lineMuted: { ...muted, flex: 1, minWidth: 0 },
    lineBody: { gap: 8, paddingLeft: 24 },
  });
}

/** Every style of the feature, made again only when the theme or the layout changes. */
export function useStyles(theme: Theme, compact: boolean) {
  return useMemo(() => createStyles(theme, compact), [theme, compact]);
}
