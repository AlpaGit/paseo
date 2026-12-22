import { useTranslation } from "@getpaseo/plugin/client";
import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import type { Cli, ImportRow } from "../../shared/import/contracts.js";
import { messages } from "./messages.js";
import { useStyles } from "./styles.js";

const CLI_NAMES: Record<Cli, string> = {
  claude: "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
};

/** Where a1pa's part of the conversation ends, how it goes on, and what a1pa still held of it. */
export function ImportedRow({ item, theme }: PluginTimelineItemProps<ImportRow>) {
  const { t, locale } = useTranslation(messages);
  const styles = useStyles(theme);
  const { at, context, cli, questions, goal, draft, queue } = item.data;
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(at);
  const name = cli ? CLI_NAMES[cli] : "";
  const blocks = [
    ...questions.map(({ text, choices }) => ({
      key: `question:${text}`,
      title: t("rowQuestion"),
      text: [
        text,
        ...choices.map(({ label, recommended }) =>
          recommended ? `- ${t("rowChoice", { label })}` : `- ${label}`,
        ),
      ].join("\n"),
    })),
    ...(goal ? [{ key: "goal", title: t("rowGoal"), text: goal }] : []),
    ...(draft ? [{ key: "draft", title: t("rowDraft"), text: draft }] : []),
    ...queue.map((text) => ({ key: `queue:${text}`, title: t("rowQueue"), text })),
  ];
  function next(): string {
    if (context === "history") return t("rowHistory");
    return t(context === "partial" ? "rowPartial" : "rowSession", { cli: name });
  }
  return (
    <View style={styles.row}>
      <View style={styles.block}>
        <Text style={styles.title}>{t("rowTitle", { date })}</Text>
        <Text style={styles.muted}>{next()}</Text>
      </View>
      {blocks.map(({ key, title, text }) => (
        <View key={key} style={styles.block}>
          <Text style={styles.title}>{title}</Text>
          <Text selectable style={styles.muted}>
            {text}
          </Text>
        </View>
      ))}
    </View>
  );
}
