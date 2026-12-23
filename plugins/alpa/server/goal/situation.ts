import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { GoalStep } from "../../shared/goal/contracts.js";
import { isAsking } from "../decisions/blocking.js";

type Paseo = PluginHandlerContext["paseo"];

export interface Situation {
  /** Why nothing may be sent to the chat now; null when it rests. */
  held: Exclude<GoalStep, "checking" | "delayed" | "failed"> | null;
  /** Shells, monitors and wake-ups that start the agent again by themselves. */
  background: number;
}

/** What the chat does; null once it is gone or put away. */
export async function situationOf(paseo: Paseo, agentId: string): Promise<Situation | null> {
  const handle = paseo.agents.ref(agentId);
  const found = await handle.refresh();
  if (!found || found.agent.archivedAt) return null;
  const { status, currentModeId, backgroundWork, waitingOn = 0 } = found.agent;
  const background = backgroundWork?.count ?? 0;
  const held = (): Situation["held"] => {
    if (status === "running" || status === "initializing") return "working";
    if (currentModeId === "plan") return "planning";
    if (isAsking(agentId)) return "asking";
    // Agents it started: their report opens its next turn.
    return waitingOn > background ? "waiting" : null;
  };
  // What waits in the queue goes first, and opens a turn whose end comes back here.
  const { items } = await handle.queue.list();
  return { held: items.length > 0 ? "working" : held(), background };
}
