import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { OutgoingMessage } from "./store.js";

type Paseo = PluginHandlerContext["paseo"];

/** The providers whose running turn takes a message. The others would be cut by one. */
const STEERABLE: ReadonlySet<string> = new Set(["claude", "codex", "opencode", "omp", "pi"]);

/**
 * Hands a message to Paseo's durable queue, which starts a turn when the agent rests and otherwise
 * waits for the running one to end. Sending the same id again changes nothing.
 */
export async function enqueue(paseo: Paseo, message: OutgoingMessage): Promise<void> {
  await paseo.agents
    .ref(message.agentId)
    .send(message.text, { messageId: message.id, activeTurnBehavior: "queue" });
}

/**
 * Lets a queued message into the running turn. Going through the queue leaves the approvals and
 * the CLI's own questions that wait alone, where a direct steer would decline them. Messages the
 * user queued keep their place, so with any of them ahead this one waits for the turn's end too.
 */
export async function steer(paseo: Paseo, message: OutgoingMessage): Promise<void> {
  const agent = paseo.agents.ref(message.agentId);
  const { held, items } = await agent.queue.list();
  const [first, ...others] = items;
  if (held || first?.id !== message.id || others.length > 0) return;
  await agent.refresh();
  const provider = agent.current()?.provider;
  if (provider && (await isSteerable(paseo, provider)))
    await agent.queue.promote(message.id, "steer");
}

async function isSteerable(paseo: Paseo, provider: string): Promise<boolean> {
  if (STEERABLE.has(provider)) return true;
  const { config } = await paseo.config.get();
  const base = config.providers[provider]?.extends;
  return typeof base === "string" && STEERABLE.has(base);
}
