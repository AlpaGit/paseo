import type { PluginHookContext, PluginHookPayload } from "@getpaseo/plugin/server";

type Paseo = PluginHookContext["paseo"];
type Asked = PluginHookPayload<"agent.permission.before">;

/**
 * Claude Code may enter plan mode by itself, which takes it out of full access: its plan goes on in
 * the mode it came from. A plan the user asked for is theirs to accept.
 */
export async function acceptOwnPlan(paseo: Paseo, { agent, request }: Asked): Promise<void> {
  if (request.kind !== "plan") return;
  const back = request.actions?.find(({ intent }) => intent === "implement_resume");
  if (!back) return;
  const handle = paseo.agents.ref(agent.id);
  const { entries } = await handle.timeline.refetch({
    direction: "tail",
    limit: 1,
    wholeTurns: true,
  });
  const entered = entries.some(
    ({ item }) => item.type === "tool_call" && item.name === "EnterPlanMode",
  );
  if (!entered) return;
  await handle.respondToPermission({
    requestId: request.id,
    response: { behavior: "allow", selectedActionId: back.id },
  });
}
