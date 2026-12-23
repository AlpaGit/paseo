import { useEffect, useRef, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useOptionalToast } from "@/contexts/toast-api-context";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { planTimelinePromptJump } from "@/timeline/timeline-sync-plan";
import { getMessageTarget, subscribeToMessageTarget, takeMessageTarget } from "../message-target";
import type { ChatFindFailure, ChatFindModel } from "./model";

export const FAILURE_TEXT: Record<ChatFindFailure, string> = {
  connection: "paneFind.connectionFailure",
  historyChanged: "paneFind.historyChangedFailure",
  reveal: "paneFind.revealFailure",
};
/** How long the words stay marked: the eye lands on them, and nothing stays marked. */
const MARKED_FOR_MS = 2_500;

/** Loads the part of the chat's history around a message. */
export function loadAround(serverId: string, agentId: string, epoch: string, seq: number) {
  return getHostRuntimeStore().fetchAgentTimeline(
    serverId,
    agentId,
    planTimelinePromptJump({ epoch, seq }),
  );
}

/** Shows the message something outside the chat asked for, once the chat's history is loaded. */
export function useAskedMessage(input: {
  agentId: string;
  serverId: string;
  isReady: boolean;
  model: ChatFindModel;
}): void {
  const { agentId, serverId, isReady, model } = input;
  const { t } = useTranslation();
  const toast = useOptionalToast();
  const unmarking = useRef<ReturnType<typeof setTimeout>>(undefined);
  const asked = useSyncExternalStore(subscribeToMessageTarget, getMessageTarget, getMessageTarget);
  useEffect(() => {
    if (!isReady || asked?.agentId !== agentId || asked.serverId !== serverId) return;
    takeMessageTarget(asked);
    clearTimeout(unmarking.current);
    void model.show(asked).then((failure) => {
      if (failure) toast?.error(t(FAILURE_TEXT[failure]));
      else unmarking.current = setTimeout(model.unmark, MARKED_FOR_MS);
      return undefined;
    });
  }, [agentId, asked, isReady, model, serverId, t, toast]);
}
