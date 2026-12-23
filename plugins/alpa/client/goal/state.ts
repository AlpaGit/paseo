import type { PluginClientContext } from "@getpaseo/plugin/client";
import { useSyncExternalStore } from "react";
import { followGoals, type GoalsState } from "../../shared/goal/contracts.js";

/** The goals and reviews of this host: one subscription, shared by every surface. */
export function createGoalsSource() {
  let state: GoalsState = { goals: [], reviews: [] };
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };

  function useSelected<Selection>(select: (state: GoalsState) => Selection): Selection {
    const read = () => select(state);
    return useSyncExternalStore(subscribe, read, read);
  }

  return {
    /** The host sends everything again when the connection comes back. */
    start(client: PluginClientContext): () => void {
      const subscription = client.subscribe(followGoals, {}, (next) => {
        const known = new Map(state.goals.map((goal) => [goal.agentId, goal]));
        // One that did not change keeps its object, so its surfaces do not render again.
        const goals = next.goals.map((goal) => {
          const before = known.get(goal.agentId);
          return before && JSON.stringify(before) === JSON.stringify(goal) ? before : goal;
        });
        state = { ...next, goals };
        for (const listener of listeners) listener();
      });
      // A user without the right to run plugins sees no goal; nothing else depends on it.
      subscription.ready.catch((error: unknown) => console.warn("[goal]", error));
      return subscription;
    },
    useGoal: (agentId: string) =>
      useSelected(({ goals }) => goals.find((goal) => goal.agentId === agentId)),
    /** Undefined when no review runs, null when it goes well, else why it waits. */
    useReviewDelay: (agentId: string) =>
      useSelected(({ reviews }) => reviews.find((review) => review.agentId === agentId)?.delay),
    useIsBlocked: (workspaceId: string) =>
      useSelected(({ goals }) =>
        goals.some((goal) => goal.workspaceId === workspaceId && goal.state === "blocked"),
      ),
  };
}
export type GoalsSource = ReturnType<typeof createGoalsSource>;
