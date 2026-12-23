import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import { ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback } from "react";
import { Text, View } from "react-native";
import { pauseGoal, resumeGoal, stopGoal, type GoalView } from "../../shared/goal/contracts.js";
import { Button } from "../decisions/button.js";
import { messages } from "./messages.js";
import { useStyles, type Theme } from "./styles.js";

/** Where the goal stands, in one sentence. */
function useSentence(goal: GoalView): string {
  const { t } = useTranslation(messages);
  const { state, step, turns, limited } = goal;
  const reason = goal.reason ?? "";
  if (state === "paused") return t(limited ? "stateLimited" : "statePaused", { count: turns });
  if (state === "blocked") return t("stateBlocked", { reason });
  switch (step) {
    case "working":
      return t("stateWorking", { turn: turns + 1 });
    case "checking":
      return t("stateChecking", { turns });
    case "delayed":
      return t("stateCheckDelayed", { reason });
    case "waiting":
      return t("stateWaiting");
    case "asking":
      return t("stateAsking");
    case "planning":
      return t("statePlanning");
    case "failed":
      return t("stateFailed", { reason });
  }
}

/** The objective, where it stands, and what the user can do of it. */
export function GoalPanel({
  goal,
  theme,
  compact,
  onEdit,
  onStop,
}: {
  goal: GoalView;
  theme: Theme;
  compact: boolean;
  onEdit?(): void;
  onStop?(): void;
}) {
  const { t } = useTranslation(messages);
  const styles = useStyles(theme, compact);
  const { agentId, state, step, next } = goal;
  const pause = useRpc(pauseGoal);
  const resume = useRpc(resumeGoal);
  const stop = useRpc(stopGoal);
  const run = useRun();
  const onPause = useCallback(() => run(pause({ agentId })), [agentId, pause, run]);
  const onResume = useCallback(() => run(resume({ agentId })), [agentId, resume, run]);
  const onEnd = useCallback(() => {
    run(stop({ agentId }));
    onStop?.();
  }, [agentId, onStop, run, stop]);
  const sentence = useSentence(goal);
  const isHeld = state !== "on" || step === "failed" || step === "waiting" || step === "planning";
  const saysReason = state === "blocked" || step === "failed" || step === "delayed";
  return (
    <View style={styles.panel}>
      <ScrollView style={styles.objective}>
        <Text selectable style={styles.strong}>
          {goal.objective}
        </Text>
      </ScrollView>
      <View style={styles.words}>
        <Text selectable style={styles.text}>
          {sentence}
        </Text>
        {goal.reason && !saysReason ? (
          <Text selectable style={styles.muted}>
            {t("lastVerdict", { reason: goal.reason })}
          </Text>
        ) : null}
        {next ? (
          <Text selectable style={styles.muted}>
            {t("nextStep", { next })}
          </Text>
        ) : null}
      </View>
      <View style={styles.buttons}>
        {isHeld ? (
          <Button primary label={t("resume")} theme={theme} compact={compact} onPress={onResume} />
        ) : null}
        {state === "on" ? (
          <Button label={t("pause")} theme={theme} compact={compact} onPress={onPause} />
        ) : null}
        <Button label={t("stop")} theme={theme} compact={compact} onPress={onEnd} />
        {onEdit ? (
          <Button label={t("edit")} theme={theme} compact={compact} onPress={onEdit} />
        ) : null}
      </View>
    </View>
  );
}

/** Runs a call the user asked for and says when it failed. */
export function useRun(): (call: Promise<unknown>) => void {
  const toast = useToast();
  return useCallback(
    (call) => {
      call.catch((error: unknown) =>
        toast.error(error instanceof Error ? error.message : String(error)),
      );
    },
    [toast],
  );
}
