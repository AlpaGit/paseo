import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { reviewViewSchema } from "../review/contracts.js";

export const objectiveSchema = z.string().trim().min(1).max(20_000);

/** Turns after which the user may have a goal pause by itself. */
export const TURN_LIMITS = [5, 10, 25, 50] as const;

/**
 * What an active goal does. `delayed`: its reviewer waits for a limit or a failure to pass. `waiting`: for its own background work or agents. `asking`: for the
 * answer to a question that blocks. `failed`: the last turn did, and whoever resumes it, this goal
 * goes on with the next that ends well.
 */
export const stepSchema = z.enum([
  "working",
  "checking",
  "delayed",
  "waiting",
  "asking",
  "planning",
  "failed",
]);
export type GoalStep = z.infer<typeof stepSchema>;

export const goalStateSchema = z.enum(["on", "paused", "blocked"]);

export const goalViewSchema = z.object({
  agentId: z.string(),
  workspaceId: z.string().nullable(),
  id: z.string(),
  objective: z.string(),
  state: goalStateSchema,
  step: stepSchema,
  /** Turns it took so far. */
  turns: z.number(),
  maxTurns: z.number().nullable(),
  /** The reviewer's last words, or why it is held up. */
  reason: z.string().nullable(),
  next: z.string().nullable(),
  /** Paused by the user's limit rather than by the user. */
  limited: z.boolean(),
});
export type GoalView = z.infer<typeof goalViewSchema>;

/** Every goal and every review at work, whole at each change: a handful at most. */
export const followGoals = defineSubscription({
  name: "goal.follow",
  input: z.object({}),
  event: z.object({ goals: z.array(goalViewSchema), reviews: z.array(reviewViewSchema) }),
});
export type GoalsState = z.infer<typeof followGoals.event>;

const target = z.object({ agentId: z.string() });

export const setGoal = defineRpc({
  name: "goal.set",
  input: target.extend({ objective: objectiveSchema }),
  output: z.object({}),
});

export const pauseGoal = defineRpc({ name: "goal.pause", input: target, output: z.object({}) });
export const resumeGoal = defineRpc({ name: "goal.resume", input: target, output: z.object({}) });
/** Drops the goal. The agent's turn, if one runs, goes on. */
export const stopGoal = defineRpc({ name: "goal.stop", input: target, output: z.object({}) });

export const limitGoal = defineRpc({
  name: "goal.limit",
  input: target.extend({ maxTurns: z.number().int().min(1).nullable() }),
  output: z.object({}),
});

export const GOAL_ROW = { kind: "goal-verdict", version: 1 } as const;

export const goalRowSchema = z.object({
  result: z.enum(["met", "blocked", "limited"]),
  objective: z.string(),
  turns: z.number(),
  reason: z.string(),
});
export type GoalRow = z.infer<typeof goalRowSchema>;
