import type { PluginHostProps } from "@getpaseo/plugin/client";
import { useMemo } from "react";
import { StyleSheet } from "react-native";

export type Theme = PluginHostProps["theme"];

function createStyles(theme: Theme, compact: boolean) {
  const { colors, fontSize } = theme;
  const base = fontSize?.base ?? 14;
  const lineHeight = Math.round(base * 1.5);
  const touch = compact ? 44 : 32;
  const side = compact ? 16 : 24;
  const text = { color: colors.foreground, fontSize: base, lineHeight };
  const muted = { ...text, color: colors.foregroundMuted };
  const center = { flexDirection: "row" as const, alignItems: "center" as const };
  const row = { gap: 2, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 8 };
  /** As wide as a chat reads well. */
  const column = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const };
  return StyleSheet.create({
    screen: { flex: 1, flexDirection: "row", backgroundColor: colors.surface0 },
    list: {
      width: compact ? "100%" : 260,
      flexGrow: compact ? 1 : 0,
      flexShrink: 0,
      borderRightWidth: compact ? 0 : 1,
      borderColor: colors.border,
    },
    listBody: { gap: 2, padding: compact ? 16 : 12 },
    row,
    rowActive: { ...row, backgroundColor: colors.surface2 },
    text,
    muted,
    strong: { ...text, fontWeight: "500" },
    room: { flex: 1, minWidth: 0 },
    head: {
      ...center,
      gap: 12,
      minHeight: compact ? 52 : 48,
      paddingHorizontal: side,
      borderBottomWidth: 1,
      borderColor: colors.border,
    },
    headTitle: { ...text, flex: 1, fontWeight: "500" },
    posts: { flex: 1 },
    postsBody: { ...column, gap: 20, paddingHorizontal: side, paddingVertical: 24 },
    post: { gap: 2 },
    postHead: { ...center, gap: 8 },
    notice: { ...column, gap: 4, paddingHorizontal: side, paddingTop: 12 },
    actions: { flexDirection: "row", flexWrap: "wrap", columnGap: 20 },
    foot: { ...column, gap: 8, paddingHorizontal: side, paddingTop: 8, paddingBottom: 16 },
    names: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    name: {
      ...center,
      minHeight: touch,
      paddingHorizontal: 12,
      borderRadius: 8,
      backgroundColor: colors.surface2,
    },
    write: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
    input: {
      flexGrow: 1,
      flexShrink: 1,
      minWidth: 0,
      minHeight: compact ? 48 : 40,
      maxHeight: 160,
      paddingHorizontal: 12,
      paddingVertical: compact ? 13 : 10,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface0,
      color: colors.foreground,
      // Under 16, a phone's browser zooms in on the field.
      fontSize: compact ? Math.max(base, 16) : base,
    },
    empty: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
      gap: 6,
      padding: 32,
    },
    emptyText: { ...muted, maxWidth: 420, textAlign: "center" },
    form: { gap: 12, paddingBottom: 12 },
    member: { gap: 2, paddingVertical: 10 },
  });
}

/** Every style of the feature, made again only when the theme or the layout changes. */
export function useStyles(theme: Theme, compact: boolean) {
  return useMemo(() => createStyles(theme, compact), [theme, compact]);
}
