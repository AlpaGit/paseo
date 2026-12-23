import { useTranslation, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Markdown } from "@getpaseo/plugin/client/ui";
import { useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { ImagesRow } from "../../shared/images/contracts.js";
import { messages } from "./messages.js";

type Theme = PluginTimelineItemProps<ImagesRow>["theme"];

function createStyles({ colors, fontSize }: Theme) {
  const base = fontSize?.base ?? 14;
  return StyleSheet.create({
    row: { gap: 8, paddingVertical: 8 },
    images: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    whole: { width: "100%" },
    // Two on a line, on a phone as well: each one opens large.
    half: { flexBasis: "40%", flexGrow: 1, minWidth: 0 },
    caption: { color: colors.foregroundMuted, fontSize: base, lineHeight: Math.round(base * 1.5) },
  });
}

/**
 * Paseo's own Markdown images: they come from the host as a file does, are cached on the device,
 * and open large with a zoom.
 */
export function ImagesRowView({ item, theme }: PluginTimelineItemProps<ImagesRow>) {
  const { t } = useTranslation(messages);
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { files, caption, madeBy } = item.data;
  const total = files.length;
  return (
    <View style={styles.row}>
      <View style={styles.images}>
        {files.map((file, index) => {
          const alt = total === 1 ? t("one") : t("image", { position: index + 1, total });
          return (
            <View key={file} style={total === 1 ? styles.whole : styles.half}>
              <Markdown>{`![${alt}](<${file.replaceAll("\\", "/")}>)`}</Markdown>
            </View>
          );
        })}
      </View>
      {caption ? <Text style={styles.caption}>{caption}</Text> : null}
      {madeBy ? <Text style={styles.caption}>{t("madeBy", { account: madeBy })}</Text> : null}
    </View>
  );
}
