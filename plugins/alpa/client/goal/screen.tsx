import { useAgent, usePaseo, useRpc, useTranslation } from "@getpaseo/plugin/client";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import {
  ScrollView,
  SettingsCard,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { limitGoal, setGoal, TURN_LIMITS, type GoalView } from "../../shared/goal/contracts.js";
import { REVIEW_KEY } from "../../shared/review/contracts.js";
import { Button } from "../decisions/button.js";
import { messages } from "./messages.js";
import { GoalPanel, useRun } from "./panel.js";
import type { GoalsSource } from "./state.js";
import { useStyles } from "./styles.js";

type Surface = Pick<PluginScreenProps, "theme" | "layout">;

export function createGoalScreen(source: GoalsSource) {
  /** The goal of one chat and whether its work is reviewed. */
  return function GoalScreen({ params, theme, layout }: PluginScreenProps) {
    const styles = useStyles(theme, layout.compact);
    const agentId = params.agentId ?? "";
    const goal = source.useGoal(agentId);
    if (!agentId) return null;
    return (
      <ScrollView style={styles.screen} contentContainerStyle={styles.screenBody}>
        <View style={styles.card}>
          {goal ? (
            <CurrentGoal key={goal.id} goal={goal} theme={theme} layout={layout} />
          ) : (
            <ObjectiveForm agentId={agentId} theme={theme} layout={layout} />
          )}
        </View>
        <Options agentId={agentId} goal={goal} />
      </ScrollView>
    );
  };
}

function CurrentGoal({ goal, theme, layout }: Surface & { goal: GoalView }) {
  const [isEditing, setEditing] = useState(false);
  const edit = useCallback(() => setEditing(true), []);
  const close = useCallback(() => setEditing(false), []);
  if (isEditing)
    return (
      <ObjectiveForm
        agentId={goal.agentId}
        objective={goal.objective}
        onClose={close}
        theme={theme}
        layout={layout}
      />
    );
  return <GoalPanel goal={goal} theme={theme} compact={layout.compact} onEdit={edit} />;
}

function ObjectiveForm({
  agentId,
  objective = "",
  onClose,
  theme,
  layout,
}: Surface & { agentId: string; objective?: string; onClose?(): void }) {
  const { t } = useTranslation(messages);
  const { compact } = layout;
  const styles = useStyles(theme, compact);
  const set = useRpc(setGoal);
  const toast = useToast();
  const [text, setText] = useState(objective);
  const [isSending, setSending] = useState(false);
  const words = text.trim();
  const start = useCallback(async () => {
    setSending(true);
    try {
      await set({ agentId, objective: words });
      onClose?.();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
    setSending(false);
  }, [agentId, onClose, set, toast, words]);
  const onStart = useCallback(() => void start(), [start]);
  return (
    <>
      <Text style={styles.muted}>{t("objectiveHint")}</Text>
      <TextInput
        multiline
        accessibilityLabel={t("objective")}
        placeholder={t("objectivePlaceholder")}
        placeholderTextColor={theme.colors.foregroundMuted}
        defaultValue={objective}
        onChangeText={setText}
        style={styles.input}
      />
      <View style={styles.buttons}>
        <Button
          primary
          label={t(objective ? "replace" : "start")}
          theme={theme}
          compact={compact}
          disabled={isSending || !words || words === objective}
          onPress={onStart}
        />
        {onClose ? (
          <Button label={t("cancel")} theme={theme} compact={compact} onPress={onClose} />
        ) : null}
      </View>
    </>
  );
}

const NO_LIMIT = "none";

function Options({ agentId, goal }: { agentId: string; goal: GoalView | undefined }) {
  const { t } = useTranslation(messages);
  const title = useAgent(agentId, (agent) => agent.title);
  const isReviewed = useAgent(agentId, (agent) => agent.metadata[REVIEW_KEY] === true);
  const paseo = usePaseo();
  const limit = useRpc(limitGoal);
  const run = useRun();
  const limits = useMemo(
    () => [
      { value: NO_LIMIT, label: t("noLimit") },
      ...TURN_LIMITS.map((turns) => ({ value: String(turns), label: t("limitTurns", { turns }) })),
    ],
    [t],
  );
  const onReview = useCallback(
    (on: boolean) => run(paseo.agents.ref(agentId).setMetadata({ [REVIEW_KEY]: on || null })),
    [agentId, paseo, run],
  );
  const onLimit = useCallback(
    (value: string) => run(limit({ agentId, maxTurns: value === NO_LIMIT ? null : Number(value) })),
    [agentId, limit, run],
  );
  return (
    <SettingsSection title={title ?? t("title")}>
      <SettingsCard>
        {goal ? (
          <SettingsSelect
            label={t("limit")}
            value={goal.maxTurns === null ? NO_LIMIT : String(goal.maxTurns)}
            options={limits}
            onValueChange={onLimit}
          />
        ) : null}
        <SettingsSwitch
          label={t("reviewChat")}
          hint={t("reviewChatHint")}
          value={isReviewed === true}
          onValueChange={onReview}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
