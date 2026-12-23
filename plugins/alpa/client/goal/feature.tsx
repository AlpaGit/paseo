import type { PluginCleanup } from "@getpaseo/plugin";
import {
  useComposer,
  useTranslation,
  type PluginClientContext,
  type PluginWorkspaceRowBadgeItemProps,
} from "@getpaseo/plugin/client";
import { Toggle, WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useCallback } from "react";
import {
  GOAL_ROW,
  goalRowSchema,
  pauseGoal,
  resumeGoal,
  setGoal,
  stopGoal,
} from "../../shared/goal/contracts.js";
import { readGoalMessage } from "../../shared/goal/message.js";
import { REVIEW_KEY, REVIEW_ROW, reviewRowSchema } from "../../shared/review/contracts.js";
import { readReport } from "../../shared/review/report.js";
import {
  GOAL_LINE,
  GoalLine,
  goalLineSchema,
  REPORT_LINE,
  ReportLine,
  reportLineSchema,
  ReviewLine,
  VerdictLine,
} from "./lines.js";
import { messages } from "./messages.js";
import { createPills } from "./pill.js";
import { createGoalScreen } from "./screen.js";
import { GoalSettings } from "./settings.js";
import { createGoalsSource } from "./state.js";

const SCREEN = "goal";
const ICON = "Target";

/** `/goal` words that are not an objective, in either language. */
const ORDERS = new Map([
  ["pause", pauseGoal],
  ["resume", resumeGoal],
  ["reprendre", resumeGoal],
  ["stop", stopGoal],
  ["clear", stopGoal],
  ["arrêter", stopGoal],
]);

export function contributeGoal(client: PluginClientContext): PluginCleanup {
  const source = createGoalsSource();
  const { GoalPill, ReviewPill } = createPills(source);

  function BlockedBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
    const { t } = useTranslation(messages);
    if (!source.useIsBlocked(workspaceId)) return null;
    return <WorkspaceRowBadge icon={ICON} tone="warning" accessibilityLabel={t("blockedBadge")} />;
  }

  const removers = [
    source.start(client),
    client.addComposerPillItem({
      id: "goal",
      title: messages.message("title"),
      Component: GoalPill,
    }),
    client.addComposerPillItem({
      id: "review",
      title: messages.message("reviewing"),
      Component: ReviewPill,
    }),
    client.addComposerItem({ id: "review", Component: ReviewToggle }),
    client.addWorkspaceRowBadgeItem({
      id: "goal",
      title: messages.message("title"),
      icon: ICON,
      Component: BlockedBadge,
    }),
    // What the plugin writes to the agent is long and in English: the user reads a line.
    client.addTimelineTransformer({
      id: "goal-messages",
      query: { itemType: "user_message" },
      transform({ item }) {
        if (!item.clientMessageId?.startsWith("alpa-")) return undefined;
        const goal = readGoalMessage(item.text);
        if (goal) return { items: [{ type: "plugin", ...GOAL_LINE, data: { ...goal } }] };
        const report = readReport(item.text);
        if (report) return { items: [{ type: "plugin", ...REPORT_LINE, data: { ...report } }] };
        return undefined;
      },
    }),
    client.addTimelineRenderer({ ...GOAL_LINE, schema: goalLineSchema, Component: GoalLine }),
    client.addTimelineRenderer({ ...REPORT_LINE, schema: reportLineSchema, Component: ReportLine }),
    client.addTimelineRenderer({ ...GOAL_ROW, schema: goalRowSchema, Component: VerdictLine }),
    client.addTimelineRenderer({ ...REVIEW_ROW, schema: reviewRowSchema, Component: ReviewLine }),
    client.addScreen({
      id: SCREEN,
      title: messages.message("title"),
      Component: createGoalScreen(source),
    }),
    client.addSettingsScreen({
      id: SCREEN,
      title: messages.message("settingsTitle"),
      icon: ICON,
      Component: GoalSettings,
    }),
    client.addCommandCenterItem({
      id: "goal",
      title: messages.message("commandGoal"),
      icon: ICON,
      keywords: ["goal", "objectif", "loop", "boucle", "until", "jusqu"],
      context: "agent",
      onSelect: ({ openScreen, agent }) =>
        openScreen({ screenId: SCREEN, params: { agentId: agent.id } }),
    }),
    client.addCommandCenterItem({
      id: "review",
      title: messages.message("commandReview"),
      icon: "ScanSearch",
      keywords: ["review", "revue", "relecture", "adversarial"],
      context: "agent",
      onSelect: ({ openScreen, agent }) =>
        openScreen({ screenId: SCREEN, params: { agentId: agent.id } }),
    }),
    client.addSlashCommand({
      name: "goal",
      description: messages.message("slashGoal"),
      argumentHint: messages.message("slashHint"),
      context: "agent",
      async onSubmit({ args, agent, rpc, openScreen }) {
        const agentId = agent.id;
        const order = ORDERS.get(args.toLowerCase());
        if (!args) openScreen({ screenId: SCREEN, params: { agentId } });
        else if (order) await rpc(order, { agentId });
        else await rpc(setGoal, { agentId, objective: args });
      },
    }),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}

/** Shown only while it is on: whoever writes here sees that the work is reviewed, and stops it. */
function ReviewToggle() {
  const { t } = useTranslation(messages);
  const composer = useComposer();
  const set = useCallback(
    ({ value }: { value: boolean }) => composer.setMetadata({ [REVIEW_KEY]: value || null }),
    [composer],
  );
  if (composer.agent.metadata[REVIEW_KEY] !== true) return null;
  return <Toggle title={t("reviewChat")} icon="ScanSearch" value onValueChange={set} />;
}
