import { useTranslation } from "@getpaseo/plugin/client";
import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, Markdown } from "@getpaseo/plugin/client/ui";
import { useCallback, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { z } from "zod";
import type { GoalRow } from "../../shared/goal/contracts.js";
import type { GoalMessage } from "../../shared/goal/message.js";
import type { ReviewRow } from "../../shared/review/contracts.js";
import type { ReviewReport } from "../../shared/review/report.js";
import { TextButton } from "../decisions/button.js";
import { messages } from "./messages.js";
import { useStyles, type Theme } from "./styles.js";

export const GOAL_LINE = { kind: "goal-message", version: 1 } as const;
export const goalLineSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.enum(["set", "resumed"]), objective: z.string() }),
  z.object({
    kind: z.literal("continue"),
    objective: z.string(),
    reason: z.string(),
    next: z.string(),
  }),
]);
export const REPORT_LINE = { kind: "review-report", version: 1 } as const;
export const reportLineSchema = z.object({
  model: z.string(),
  findings: z.number().nullable(),
  text: z.string(),
});

/** A line of the chat: an icon, a sentence, and what it says more under it. */
function Line({
  icon,
  theme,
  compact,
  sentence,
  muted = false,
  children,
}: {
  icon: string;
  theme: Theme;
  compact: boolean;
  sentence: string;
  muted?: boolean;
  children?: ReactNode;
}) {
  const styles = useStyles(theme, compact);
  return (
    <View style={styles.line}>
      <View style={styles.lineHead}>
        <View style={styles.lineIcon}>
          <Icon name={icon} size={16} color={theme.colors.foregroundMuted} />
        </View>
        <Text selectable style={muted ? styles.lineMuted : styles.lineText}>
          {sentence}
        </Text>
      </View>
      {children}
    </View>
  );
}

/** What the plugin told the agent of its goal, without the rules that go with it. */
export function GoalLine({ item, theme, layout }: PluginTimelineItemProps<GoalMessage>) {
  const { t } = useTranslation(messages);
  const styles = useStyles(theme, layout.compact);
  const { data } = item;
  const shared = { icon: "Target", theme, compact: layout.compact };
  if (data.kind !== "continue") {
    const { objective } = data;
    const sentence = t(data.kind === "set" ? "lineSet" : "lineResumed", { objective });
    return <Line {...shared} sentence={sentence} />;
  }
  return (
    <Line {...shared} muted sentence={t("lineContinue", { reason: data.reason })}>
      <View style={styles.lineBody}>
        <Text selectable style={styles.text}>
          {t("nextStep", { next: data.next })}
        </Text>
      </View>
    </Line>
  );
}

const VERDICTS = { met: "lineMet", blocked: "lineBlocked", limited: "lineLimited" } as const;

export function VerdictLine({ item, theme, layout }: PluginTimelineItemProps<GoalRow>) {
  const { t } = useTranslation(messages);
  const styles = useStyles(theme, layout.compact);
  const { result, turns, reason } = item.data;
  return (
    <Line
      icon="Target"
      theme={theme}
      compact={layout.compact}
      sentence={t(VERDICTS[result], { count: turns })}
    >
      {reason ? (
        <View style={styles.lineBody}>
          <Text selectable style={styles.muted}>
            {reason}
          </Text>
        </View>
      ) : null}
    </Line>
  );
}

export function ReportLine({ item, theme, layout }: PluginTimelineItemProps<ReviewReport>) {
  const { t } = useTranslation(messages);
  const { model, findings: count, text } = item.data;
  const few = count === 1 ? "findingsOne" : "findings";
  const sentence = count === null ? t("reviewed", { model }) : t(few, { model, count });
  return <Opening sentence={sentence} text={text} theme={theme} compact={layout.compact} />;
}

export function ReviewLine({ item, theme, layout }: PluginTimelineItemProps<ReviewRow>) {
  const { t } = useTranslation(messages);
  const { result, model, text } = item.data;
  const sentence = result === "clean" ? t("clean", { model }) : t("reviewFailed");
  return <Opening sentence={sentence} text={text} theme={theme} compact={layout.compact} />;
}

/** The review itself stays folded: the agent's answer says what came of it. */
function Opening({
  sentence,
  text,
  theme,
  compact,
}: {
  sentence: string;
  text: string;
  theme: Theme;
  compact: boolean;
}) {
  const { t } = useTranslation(messages);
  const styles = useStyles(theme, compact);
  const [isOpen, setOpen] = useState(false);
  const toggle = useCallback(() => setOpen((before) => !before), []);
  return (
    <Line icon="ScanSearch" theme={theme} compact={compact} sentence={sentence}>
      <View style={styles.lineBody}>
        {isOpen ? <Markdown>{text}</Markdown> : null}
        <TextButton
          label={t(isOpen ? "hide" : "show")}
          theme={theme}
          compact={compact}
          onPress={toggle}
        />
      </View>
    </Line>
  );
}
