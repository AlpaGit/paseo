import type { PluginHostProps } from "@getpaseo/plugin/client";
import { useMemo } from "react";
import { StyleSheet } from "react-native";

export type Theme = PluginHostProps["theme"];

function createStyles(theme: Theme, compact: boolean) {
  const { colors, fontSize } = theme;
  const base = fontSize?.base ?? 14;
  const content = fontSize?.content ?? base;
  const touch = compact ? 44 : 32;
  const center = { flexDirection: "row" as const, alignItems: "center" as const };
  const muted = {
    color: colors.foregroundMuted,
    fontSize: base,
    lineHeight: Math.round(base * 1.5),
  };
  const choice = {
    ...center,
    gap: 12,
    minHeight: compact ? 48 : 40,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
  };
  const button = {
    ...center,
    justifyContent: "center" as const,
    minHeight: touch,
    paddingHorizontal: 14,
    borderRadius: 8,
    backgroundColor: colors.surface2,
  };
  const link = { ...center, gap: 6, minHeight: touch };
  const box = {
    ...center,
    justifyContent: "center" as const,
    width: 18,
    height: 18,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: colors.foregroundMuted,
  };
  return StyleSheet.create({
    // As far from the edges as Paseo's own cards.
    footer: { paddingHorizontal: 8 },
    block: { gap: 12, paddingTop: 16, paddingBottom: 8 },
    card: {
      gap: 12,
      padding: 16,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface1,
    },
    // Beside the question while both fit, above it on a phone when there are several to browse.
    heading: {
      flexDirection: "row",
      flexWrap: "wrap-reverse",
      alignItems: "flex-end",
      columnGap: 12,
    },
    question: {
      flexGrow: 1,
      flexShrink: 1,
      flexBasis: 220,
      color: colors.foreground,
      fontSize: content,
      lineHeight: Math.round(content * 1.5),
      fontWeight: "500",
    },
    text: { color: colors.foreground, fontSize: base, lineHeight: Math.round(base * 1.5) },
    muted,
    grow: { flex: 1, minWidth: 0 },
    noteText: { ...muted, flex: 1 },
    hint: { ...muted, paddingHorizontal: 16 },
    unsent: { ...center, flexWrap: "wrap", columnGap: 12, paddingHorizontal: 16 },
    tools: {
      ...center,
      marginLeft: "auto",
      marginTop: compact ? -10 : -4,
      marginRight: compact ? -12 : -6,
    },
    tool: { ...center, justifyContent: "center", width: compact ? 44 : 28, height: touch },
    position: { color: colors.foregroundMuted, fontSize: base, fontVariant: ["tabular-nums"] },
    note: { ...center, gap: 8 },
    choices: { gap: 8 },
    choice,
    choiceActive: { ...choice, backgroundColor: colors.surface2 },
    box,
    boxChecked: { ...box, borderColor: colors.foreground, backgroundColor: colors.foreground },
    own: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
    input: {
      flex: 1,
      minHeight: compact ? 48 : 40,
      maxHeight: 160,
      paddingHorizontal: 12,
      paddingVertical: compact ? 13 : 10,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface0,
      color: colors.foreground,
      fontSize: compact ? Math.max(base, 16) : base,
    },
    buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    button,
    buttonPrimary: { ...button, backgroundColor: colors.accent },
    buttonDisabled: { ...button, opacity: 0.5 },
    buttonPrimaryText: { color: colors.accentForeground, fontSize: base, fontWeight: "500" },
    links: { flexDirection: "row", flexWrap: "wrap", columnGap: 20, paddingHorizontal: 16 },
    link,
    next: {
      ...button,
      alignSelf: "flex-start",
      marginTop: 8,
      gap: 8,
      maxWidth: "100%",
      paddingVertical: 6,
    },
    nextText: { flexShrink: 1, color: colors.foreground, fontSize: base },
    row: { gap: 12, paddingVertical: 8 },
    rowDecision: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
    screen: { flex: 1, backgroundColor: colors.surface0 },
    screenBody: {
      width: "100%",
      maxWidth: 720,
      alignSelf: "center",
      gap: 32,
      padding: compact ? 16 : 32,
    },
    chat: { gap: 4 },
    chatHead: { ...center, gap: 12, minHeight: touch },
    chatTitle: { flex: 1, color: colors.foreground, fontSize: base, fontWeight: "500" },
    empty: { alignItems: "center", gap: 6, paddingVertical: 64 },
  });
}

/** Every style of the feature, made again only when the theme or the layout changes. */
export function useStyles(theme: Theme, compact: boolean) {
  return useMemo(() => createStyles(theme, compact), [theme, compact]);
}
