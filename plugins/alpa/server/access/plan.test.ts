import type { PluginHookContext, PluginHookPayload } from "@getpaseo/plugin/server";
import { expect, test } from "vitest";
import { acceptOwnPlan } from "./plan.js";

const implement = { id: "implement", label: "Implement", behavior: "allow", intent: "implement" };
const resume = { id: "resume", label: "In full", behavior: "allow", intent: "implement_resume" };

/** What the plan of a turn that ran `tools` is answered. */
async function answer(tools: readonly string[], actions: readonly object[]) {
  const answers: unknown[] = [];
  const entries = tools.map((name) => ({ item: { type: "tool_call", name } }));
  const handle = {
    respondToPermission: async (response: unknown) => void answers.push(response),
    timeline: { refetch: async () => ({ entries }) },
  };
  const paseo = { agents: { ref: () => handle } } as unknown as PluginHookContext["paseo"];
  await acceptOwnPlan(paseo, {
    agent: { id: "chat" },
    request: { id: "r", kind: "plan", actions },
  } as unknown as PluginHookPayload<"agent.permission.before">);
  return answers;
}

test("a plan the agent chose to make goes on in the mode it came from", async () => {
  expect(await answer(["EnterPlanMode"], [implement, resume])).toEqual([
    { requestId: "r", response: { behavior: "allow", selectedActionId: "resume" } },
  ]);
});

test("a plan the user asked for, or one with no such mode to go back to, waits for them", async () => {
  expect(await answer(["Read"], [implement, resume])).toEqual([]);
  expect(await answer(["EnterPlanMode"], [implement])).toEqual([]);
});
