import type { PluginCleanup } from "@getpaseo/plugin";
import { defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { copyFork } from "../../shared/fork/contracts.js";
import { shareImages } from "../images/for-fork.js";
import { forkHost } from "./host.js";
import { excerptNotice, forkTask, forkTitle } from "./words.js";

const forkChat = defineAgentTool({
  name: "fork_chat",
  title: "Fork this chat",
  description:
    "Fork this chat into a subagent that knows everything said here so far, to explore another path in parallel. It works on `task` in the same directory while you go on, and you are notified when it finishes: never wait or poll for it. For work that does not need this chat's context, create an agent instead.",
  input: z.object({
    title: z.string().trim().min(1).max(80).describe("A few words naming the path it explores"),
    task: z.string().trim().min(1).describe("What the fork does from here"),
  }),
  async execute({ title, task }, { agent }) {
    const fork = await forkHost().delegate({
      agentId: agent.id,
      title,
      task: forkTask(task),
      onFork: (forkId) => shareImages(agent.id, forkId),
    });
    const context = fork.copied
      ? "It has this chat's whole context."
      : "This provider cannot copy its session, so it starts from an excerpt of this chat.";
    return {
      text: `Forked into subagent ${fork.agentId}. ${context} You will be notified when it finishes.`,
      structuredContent: fork,
    };
  },
});

export function contributeFork(server: PluginServerContext): PluginCleanup {
  server.addHook("agent.open.before", async ({ request }) => {
    if (request.background || request.purpose === "history") return;
    return { ...request, tools: [...request.tools, forkChat] };
  });

  server.handle(copyFork, async ({ agentId, through, locale }, { paseo }) => {
    const source = await paseo.agents.ref(agentId).refresh();
    const title = forkTitle(source?.agent.title ?? null, locale);
    const fork = await forkHost().copy({
      agentId,
      title,
      through,
      onFork: (forkId) => shareImages(agentId, forkId),
    });
    return { fork, notice: fork ? null : excerptNotice(locale) };
  });

  return () => {};
}
