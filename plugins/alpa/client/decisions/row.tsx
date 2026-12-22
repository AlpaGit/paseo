import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { changeDecision, type Answer, type AutoRow } from "../../shared/decisions/contracts.js";
import { answerWords } from "../../shared/decisions/questions.js";
import { TextButton } from "./button.js";
import { messages } from "./messages.js";
import { QuestionCard } from "./question-card.js";
import { useStyles, type Theme } from "./styles.js";

export function AutoRowView({ item, agentId, theme, layout }: PluginTimelineItemProps<AutoRow>) {
  return <AutoDecisions row={item.data} agentId={agentId} theme={theme} layout={layout} />;
}

/** What was decided without the user, and the way to change it. */
export function AutoDecisions({
  row,
  agentId,
  theme,
  layout,
}: Pick<PluginTimelineItemProps, "agentId" | "theme" | "layout"> & { row: AutoRow }) {
  const styles = useStyles(theme, layout.compact);
  return (
    <View style={styles.row} testID="decision-auto-row">
      {row.decisions.map((decision, index) => (
        <AutoDecision
          // The same question can come twice, and a row only grows at its end.
          // oxlint-disable-next-line react/no-array-index-key
          key={`${index}/${decision.question.text}`}
          agentId={agentId}
          row={row}
          index={index}
          theme={theme}
          compact={layout.compact}
        />
      ))}
    </View>
  );
}

function AutoDecision({
  agentId,
  row,
  index,
  theme,
  compact,
}: {
  agentId: string;
  row: AutoRow;
  index: number;
  theme: Theme;
  compact: boolean;
}) {
  const { t } = useTranslation(messages);
  const styles = useStyles(theme, compact);
  const change = useRpc(changeDecision);
  const toast = useToast();
  const [changing, setChanging] = useState(false);
  const open = useCallback(() => setChanging(true), []);
  const cancel = useCallback(() => setChanging(false), []);
  const decision = row.decisions[index];
  const revision = decision?.revision ?? 0;
  const onAnswer = useCallback(
    async (answer: Answer) => {
      const { changed } = await change({ agentId, rowId: row.id, index, revision, answer });
      setChanging(false);
      if (!changed) toast.show(t("changedElsewhere"), { variant: "warning" });
    },
    [agentId, change, index, revision, row.id, t, toast],
  );
  if (!decision) return null;
  const { question, answer } = decision;
  if (changing)
    return (
      <View>
        <QuestionCard
          question={question}
          current={answer}
          theme={theme}
          compact={compact}
          onAnswer={onAnswer}
        />
        <View style={styles.links}>
          <TextButton label={t("cancel")} theme={theme} compact={compact} onPress={cancel} />
        </View>
      </View>
    );
  return (
    <View style={styles.rowDecision}>
      <View style={styles.grow}>
        <Text selectable style={styles.muted}>
          {t(revision > 0 ? "yourAnswer" : "decidedAlone", { question: question.text })}
        </Text>
        <Text selectable style={styles.text}>
          {answerWords(question, answer)}
        </Text>
      </View>
      <TextButton label={t("change")} theme={theme} compact={compact} onPress={open} />
    </View>
  );
}
