import { useEffect, useMemo, useRef } from "react";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { ChatFindModel } from "./model";
import type { ChatFindProps, ChatFindExpansionProps } from "./types";
import { loadAround, useAskedMessage } from "./use-asked-message";

/** How long a loaded message can take to be one of the list's rows. */
const REVEAL_TIMEOUT_MS = 5_000;

type Bindings = Pick<ChatFindProps, "viewportRef" | "revealLoadedMessage" | "visibleMessageIds">;

function revealRow(getBindings: () => Bindings, messageId: string, signal: AbortSignal) {
  return new Promise<{ occurrence: number; count: number }>((resolve, reject) => {
    const deadline = performance.now() + REVEAL_TIMEOUT_MS;
    const look = () => {
      const { viewportRef, revealLoadedMessage, visibleMessageIds } = getBindings();
      if (signal.aborted || performance.now() >= deadline) {
        reject(new Error("The message is not in the list"));
        return;
      }
      if (!visibleMessageIds.has(messageId)) {
        revealLoadedMessage(messageId);
        requestAnimationFrame(look);
        return;
      }
      viewportRef.current?.scrollToMessage?.(messageId);
      resolve({ occurrence: 0, count: 0 });
    };
    look();
  });
}

/** Native has no find widget: it only shows the message that something outside the chat asks for. */
export function ChatFind(props: ChatFindProps) {
  const { agentId, serverId, epoch, rewindSeq, items, children } = props;
  const bindings = useRef<Bindings>(props);
  bindings.current = props;
  const active = useRetainedPanelActive();
  const model = useMemo(
    () =>
      new ChatFindModel({
        search: () => Promise.reject(new Error("Native has no chat find")),
        load: (targetEpoch, seq) => loadAround(serverId, agentId, targetEpoch, seq),
        reveal: (messageId, _query, _occurrence, signal) =>
          revealRow(() => bindings.current, messageId, signal),
        clear() {},
      }),
    [agentId, serverId],
  );
  useEffect(() => {
    model.updateHistory(epoch, items, rewindSeq);
  }, [model, epoch, items, rewindSeq]);
  useEffect(() => () => model.close(), [model]);
  useAskedMessage({ agentId, serverId, isReady: active && epoch !== null, model });
  return children;
}
export function ChatFindExpansion({ children }: ChatFindExpansionProps) {
  return children(false);
}
/** Native has no chat find, so no message is ever selected by one. */
export function useChatFindSelectedMessageId(): string | null {
  return null;
}
