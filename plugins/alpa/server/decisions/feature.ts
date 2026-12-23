import type { PluginCleanup } from "@getpaseo/plugin";
import { defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import {
  acceptRecommended,
  answerQuestion,
  changeDecision,
  decisionsSettings,
  dismissQuestion,
  followDecisions,
  retryDelivery,
  setChatAuto,
  startNext,
} from "../../shared/decisions/contracts.js";
import { resolveHome } from "../accounts/store.js";
import { whenDaemonStarts } from "../start.js";
import { answerIsAsking } from "./blocking.js";
import { provideForSwitch } from "./for-switch.js";
import { ASK_DESCRIPTION, askInput } from "./prompt.js";
import { DecisionsRuntime } from "./runtime.js";
import { DecisionStore } from "./store.js";

export function contributeDecisions(server: PluginServerContext): PluginCleanup {
  const settings = server.registerSettings(decisionsSettings);
  const runtime = new DecisionsRuntime({
    store: new DecisionStore(resolveHome(process.env)),
    readAuto: async () => {
      const state = await settings.read();
      return state.status === "ready" && state.values.auto;
    },
    now: Date.now,
    log: (message, error) => console.warn(`[decisions] ${message}`, error ?? ""),
  });
  const stopSettings = settings.subscribe((state) => {
    if (state.status === "ready") runtime.setAuto(state.values.auto);
  });

  answerIsAsking((agentId) => runtime.isAsking(agentId));
  const stopWaiting = whenDaemonStarts((paseo) => {
    runtime
      .daemonStarted(paseo)
      .catch((error: unknown) => console.warn("[decisions] could not recover", error));
  });

  const stopSwitch = provideForSwitch({
    takeQuestions: (...input) => runtime.take(...input),
    giveBackQuestions: (agentIds) => runtime.giveBack(agentIds),
  });

  const ask = defineAgentTool({
    name: "ask",
    title: "Ask the user",
    description: ASK_DESCRIPTION,
    input: askInput,
    execute: async (input, context) => ({ text: await runtime.ask(input, context) }),
  });
  server.addHook("agent.open.before", async ({ request }) => {
    // Nobody sees a background agent's chat, so nobody could answer it.
    if (request.background || !request.capabilities.tools) return;
    return { ...request, tools: [...request.tools, ask] };
  });
  server.addHook("agent.turn.before", ({ agent }, { paseo }) =>
    runtime.turnStarted(paseo, agent.id),
  );
  server.addHook("agent.turn.after", ({ agent }, { paseo }) => runtime.turnEnded(paseo, agent.id));
  server.addHook("agent.archive.after", ({ agent }) => runtime.forget(agent.id));

  server.handle(followDecisions, (_input, { push }) => runtime.follow((state) => void push(state)));
  server.handle(answerQuestion, async (input, { paseo }) => {
    await runtime.answer(paseo, input);
    return {};
  });
  server.handle(dismissQuestion, async (input, { paseo }) => {
    await runtime.dismiss(paseo, input);
    return {};
  });
  server.handle(acceptRecommended, async (input, { paseo }) => {
    await runtime.acceptRecommended(paseo, input);
    return {};
  });
  server.handle(startNext, async (input, { paseo }) => {
    await runtime.startNext(paseo, input);
    return {};
  });
  server.handle(setChatAuto, async ({ agentId, on }, { paseo }) => {
    await runtime.setChatAuto(paseo, agentId, on);
    return {};
  });
  server.handle(changeDecision, async (input, { paseo }) => ({
    changed: await runtime.change(paseo, input),
  }));
  server.handle(retryDelivery, async ({ agentId }, { paseo }) => {
    await runtime.retry(paseo, agentId);
    return {};
  });

  return () => {
    stopSwitch();
    stopWaiting();
    void stopSettings();
  };
}
