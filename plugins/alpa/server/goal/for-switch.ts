import type { PluginHandlerContext } from "@getpaseo/plugin/server";

type Paseo = PluginHandlerContext["paseo"];

export interface GoalToTake {
  objective: string;
  state: "on" | "paused" | "blocked";
  reason: string | null;
}

/** What the move from a1pa (`server/import`) asks of this folder, once the daemon has started. */
export interface GoalsForSwitch {
  /**
   * Gives a chat the goal it had, and starts no turn: the end of its next one is followed as any.
   * True when nothing at work or awaited will start that turn: the caller does, or calls
   * `followGoal`. Until one of them happens the goal stays still, a restart included.
   *
   * One move takes a goal once: called again with its `moveId`, one that was met or stopped since
   * is not made again. The next move takes anew what `pauseGoals` gave back, with its count of
   * turns. A goal the user set here is left as it stands.
   */
  takeGoal(paseo: Paseo, agentId: string, goal: GoalToTake, moveId: string): Promise<boolean>;
  /** For a chat at rest: a reviewer reads where it stands, and it goes on from there. */
  followGoal(paseo: Paseo, agentId: string): Promise<void>;
  /** Back to a1pa: these goals and the reviews of these chats send nothing more. */
  pauseGoals(agentIds: readonly string[]): Promise<void>;
}

let current: GoalsForSwitch | null = null;

export function provideForSwitch(goals: GoalsForSwitch): () => void {
  current = goals;
  return () => {
    if (current === goals) current = null;
  };
}

function ready(): GoalsForSwitch {
  if (!current) throw new Error("The goals are not ready yet");
  return current;
}

export const takeGoal: GoalsForSwitch["takeGoal"] = (...input) => ready().takeGoal(...input);
export const followGoal: GoalsForSwitch["followGoal"] = (...input) => ready().followGoal(...input);
export const pauseGoals: GoalsForSwitch["pauseGoals"] = (...input) => ready().pauseGoals(...input);
