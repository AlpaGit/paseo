import type { PluginCleanup } from "@getpaseo/plugin";
import { defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import {
  followGoals,
  limitGoal,
  pauseGoal,
  resumeGoal,
  setGoal,
  stopGoal,
  type GoalsState,
} from "../../shared/goal/contracts.js";
import { reviewSettings, stopReview } from "../../shared/review/contracts.js";
import { accountStore, resolveHome } from "../accounts/store.js";
import { onQuestionClosed } from "../decisions/blocking.js";
import { Reviewers } from "../review/reviewer.js";
import { ReviewRuntime } from "../review/runtime.js";
import { whenDaemonStarts } from "../start.js";
import { GOAL_DESCRIPTION, goalInput } from "./prompt.js";
import { provideForSwitch } from "./for-switch.js";
import { GoalRuntime } from "./runtime.js";
import { GoalStore } from "./store.js";

function log(message: string, error: unknown): void {
  console.warn(`[goal] ${message}`, error);
}

/** The goal, and the review after a turn: one reviewer, and one of them at most reads a turn. */
export function contributeGoal(server: PluginServerContext): PluginCleanup {
  const settings = server.registerSettings(reviewSettings);
  const home = resolveHome(process.env);
  const store = new GoalStore(home);
  const loaded = store.load();
  // Every entry point awaits it and reports its failure.
  loaded.catch(() => undefined);
  const reviewers = new Reviewers({ waits: () => accountStore().waits(), log });
  const listeners = new Set<(state: GoalsState) => void>();

  async function changed(): Promise<void> {
    const state = { goals: goals.views(), reviews: reviews.views() };
    for (const listener of listeners) listener(state);
    await store.save();
  }
  async function readSettings() {
    const state = await settings.read();
    return state.status === "ready" ? state.values : reviewSettings.schema.parse({});
  }
  const shared = { home, store, reviewers, changed, log };
  const reviews = new ReviewRuntime({ ...shared, settings: readSettings });
  const goals: GoalRuntime = new GoalRuntime({
    ...shared,
    reviews,
    notifications: server.notifications,
    model: async () => (await readSettings()).model,
  });

  const stopWaiting = whenDaemonStarts((paseo) => {
    loaded
      .then(() => Promise.all([goals.daemonStarted(paseo), reviews.daemonStarted(paseo)]))
      .catch((error: unknown) => log("could not go on after a restart", error));
  });
  const stopQuestions = onQuestionClosed((paseo, agentId) => {
    goals.check(paseo, agentId).catch((error: unknown) => log("could not check a goal", error));
  });

  const stopSwitch = provideForSwitch({
    async takeGoal(paseo, agentId, given, moveId) {
      await loaded;
      return goals.take(paseo, agentId, given, moveId);
    },
    async followGoal(paseo, agentId) {
      await loaded;
      // Not awaited: a reviewer takes minutes.
      goals
        .followTaken(paseo, agentId)
        .catch((error: unknown) => log("could not follow a goal", error));
    },
    async pauseGoals(agentIds) {
      await loaded;
      await Promise.all(agentIds.flatMap((id) => [goals.giveBack(id), reviews.forget(id)]));
    },
  });

  const goal = defineAgentTool({
    name: "goal",
    title: "Goal of the chat",
    description: GOAL_DESCRIPTION,
    input: goalInput,
    async execute(input, context) {
      await loaded;
      return { text: await goals.tool(input, context) };
    },
  });
  server.addHook("agent.open.before", async ({ request }) => {
    // A background agent works for another, and a reviewer is one.
    if (request.background || !request.capabilities.tools) return;
    return { ...request, tools: [...request.tools, goal] };
  });
  server.addHook("agent.turn.before", async ({ agent, turnId }) => {
    if (agent.background) return;
    await loaded;
    reviews.turnStarted(agent.id);
    await goals.turnStarted(agent.id, turnId);
  });
  server.addHook("agent.turn.after", async (event, { paseo }) => {
    if (reviewers.turnEnded(paseo, event) || event.agent.background) return;
    await loaded;
    // Not awaited: a review outlasts the 30 seconds Paseo gives a hook.
    void goals
      .turnEnded(paseo, event)
      .then((isGoal) => (isGoal ? undefined : reviews.turnEnded(paseo, event)))
      .catch((error: unknown) => log("could not follow up on a turn", error));
  });
  server.addHook("agent.archive.after", async ({ agent }) => {
    reviewers.archived(agent.id);
    if (agent.background) return;
    await loaded;
    await Promise.all([goals.forget(agent.id), reviews.forget(agent.id)]);
  });

  server.handle(followGoals, async (_input, { push }) => {
    await loaded;
    const listener = (state: GoalsState) => void push(state);
    listeners.add(listener);
    listener({ goals: goals.views(), reviews: reviews.views() });
    return () => {
      listeners.delete(listener);
    };
  });
  server.handle(setGoal, async ({ agentId, objective }, { paseo }) => {
    await loaded;
    await goals.set(paseo, agentId, objective);
    return {};
  });
  server.handle(pauseGoal, async ({ agentId }) => {
    await loaded;
    await goals.pause(agentId);
    return {};
  });
  server.handle(resumeGoal, async ({ agentId }, { paseo }) => {
    await loaded;
    await goals.resume(paseo, agentId);
    return {};
  });
  server.handle(stopGoal, async ({ agentId }) => {
    await loaded;
    await goals.forget(agentId);
    return {};
  });
  server.handle(limitGoal, async ({ agentId, maxTurns }) => {
    await loaded;
    await goals.limit(agentId, maxTurns);
    return {};
  });
  server.handle(stopReview, async ({ agentId }) => {
    await loaded;
    await reviews.forget(agentId);
    return {};
  });

  return () => {
    stopWaiting();
    stopQuestions();
    stopSwitch();
    goals.dispose();
    reviews.dispose();
    store.close();
  };
}
