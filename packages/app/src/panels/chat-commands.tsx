import Pause from "lucide-react-native/icons/pause";
import Play from "lucide-react-native/icons/play";
import Split from "lucide-react-native/icons/split";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { CommandCenterContribution } from "@/command-center/contributions";
import { getCommandCenterIcon } from "@/command-center/icon";
import { useCommandCenterActions } from "@/command-center/provider";
import { useToast } from "@/contexts/toast-context";
import { useForkAgent } from "@/hooks/use-fork-agent";
import { useScheduleMutations } from "@/hooks/use-schedule-mutations";
import { useHostSchedules } from "@/hooks/use-schedules";
import { selectAgentHeartbeats } from "@/schedules/agent-heartbeats";
import { useSessionStore } from "@/stores/session-store";
import { toErrorMessage } from "@/utils/error-messages";
import { resolveScheduleTitle } from "@/utils/schedule-format";

const FORK_KEYWORDS = ["fork chat", "fork conversation", "copy", "branch", "forker", "copier"];
const HEARTBEAT_KEYWORDS = ["heartbeat", "wake", "schedule", "réveil", "planification"];

/**
 * Our fork's Command Center commands for the focused chat: fork it, pause or resume its
 * heartbeats. A plugin's commands can neither open a chat nor read schedules. See FORK.md.
 */
export function ChatCommands({
  serverId,
  agentId,
  enabled,
}: {
  serverId: string;
  agentId: string;
  enabled: boolean;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const forkAgent = useForkAgent({ serverId, toast });
  const agent = useSessionStore((state) => {
    const session = state.sessions[serverId];
    return session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
  });
  const { loadState } = useHostSchedules(serverId);
  const { pauseSchedule, resumeSchedule } = useScheduleMutations({ serverId });

  const forkCommand = useMemo<CommandCenterContribution[]>(() => {
    if (!agent) return [];
    const title = t("message.actions.forkInNewTab");
    return [
      {
        id: "chat:fork",
        group: "chat",
        groupRank: 1.4,
        rank: 0,
        visibility: "query",
        keywords: FORK_KEYWORDS,
        presentation: { kind: "action", title, icon: getCommandCenterIcon(Split) },
        run: async () => {
          const dismiss = toast.show(`${title}…`, { durationMs: null });
          try {
            await forkAgent({ agentId, agent, workspaceId: agent.workspaceId, target: "tab" });
          } finally {
            dismiss();
          }
        },
      },
    ];
  }, [agent, agentId, forkAgent, t, toast]);

  const heartbeatCommands = useMemo<CommandCenterContribution[]>(() => {
    if (loadState.status !== "loaded") return [];
    return selectAgentHeartbeats(loadState.data, { serverId, agentId }).map((heartbeat, index) => {
      const paused = heartbeat.status === "paused";
      const verb = t(paused ? "message.agentHeartbeats.resume" : "message.agentHeartbeats.pause");
      return {
        id: `chat:heartbeat:${heartbeat.id}`,
        group: "chat",
        groupRank: 1.4,
        rank: index + 1,
        visibility: "query",
        keywords: HEARTBEAT_KEYWORDS,
        presentation: {
          kind: "action",
          title: `${verb} ${resolveScheduleTitle(heartbeat)}`,
          subtitle: t("message.agentHeartbeats.title"),
          icon: getCommandCenterIcon(paused ? Play : Pause),
        },
        run: async () => {
          try {
            await (paused ? resumeSchedule(heartbeat.id) : pauseSchedule(heartbeat.id));
          } catch (error) {
            toast.error(toErrorMessage(error));
          }
        },
      };
    });
  }, [agentId, loadState, pauseSchedule, resumeSchedule, serverId, t, toast]);

  const actions = useMemo(
    () => [...forkCommand, ...heartbeatCommands],
    [forkCommand, heartbeatCommands],
  );
  useCommandCenterActions({
    sourceId: `chat:${serverId}:${agentId}`,
    enabled: enabled && actions.length > 0,
    actions,
  });
  return null;
}
