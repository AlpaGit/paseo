import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import type {
  PluginComposerPillItemProps,
  PluginComposerPillPopoverProps,
} from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { useCallback, type ComponentType } from "react";
import { Text, View } from "react-native";
import type { GoalView } from "../../shared/goal/contracts.js";
import { stopReview } from "../../shared/review/contracts.js";
import { Button } from "../decisions/button.js";
import { messages } from "./messages.js";
import { GoalPanel, useRun } from "./panel.js";
import type { GoalsSource } from "./state.js";
import { useStyles } from "./styles.js";

type Label = "pillWorking" | "pillChecking" | "pillWaiting" | "pillPaused" | "pillBlocked";

function labelOf({ state, step }: GoalView): Label {
  if (state === "paused") return "pillPaused";
  if (state === "blocked") return "pillBlocked";
  if (step === "working") return "pillWorking";
  return step === "checking" || step === "delayed" ? "pillChecking" : "pillWaiting";
}

/** Above the composer while there is something to say: the goal, and a review at work. */
export function createPills(source: GoalsSource) {
  function GoalDetails({ agentId, theme, layout, close }: PluginComposerPillPopoverProps) {
    const styles = useStyles(theme, layout.compact);
    const goal = source.useGoal(agentId);
    if (!goal) return null;
    return (
      <View style={styles.popover}>
        <GoalPanel goal={goal} theme={theme} compact={layout.compact} onStop={close} />
      </View>
    );
  }

  function ReviewDetails({ agentId, theme, layout, close }: PluginComposerPillPopoverProps) {
    const { t } = useTranslation(messages);
    const styles = useStyles(theme, layout.compact);
    const delay = source.useReviewDelay(agentId);
    const stop = useRpc(stopReview);
    const run = useRun();
    const onStop = useCallback(() => {
      run(stop({ agentId }));
      close();
    }, [agentId, close, run, stop]);
    return (
      <View style={styles.popover}>
        <Text style={styles.text}>
          {delay ? t("reviewDelayed", { reason: delay }) : t("reviewChatHint")}
        </Text>
        <View style={styles.buttons}>
          <Button label={t("stop")} theme={theme} compact={layout.compact} onPress={onStop} />
        </View>
      </View>
    );
  }

  function GoalPill({ agentId, openPopover }: PluginComposerPillItemProps) {
    const { t } = useTranslation(messages);
    const goal = source.useGoal(agentId);
    const open = useOpen(openPopover, GoalDetails);
    if (!goal) return null;
    return (
      <ComposerPill
        icon="Target"
        label={t(labelOf(goal), { turn: goal.turns + 1 })}
        title={goal.objective.slice(0, 200)}
        onPress={open}
      />
    );
  }

  function ReviewPill({ agentId, openPopover }: PluginComposerPillItemProps) {
    const { t } = useTranslation(messages);
    const isRunning = source.useReviewDelay(agentId) !== undefined;
    const open = useOpen(openPopover, ReviewDetails);
    if (!isRunning) return null;
    return <ComposerPill icon="ScanSearch" label={t("reviewing")} onPress={open} />;
  }

  return { GoalPill, ReviewPill };
}

function useOpen(
  openPopover: PluginComposerPillItemProps["openPopover"],
  Content: ComponentType<PluginComposerPillPopoverProps>,
) {
  return useCallback(() => openPopover(Content), [Content, openPopover]);
}
