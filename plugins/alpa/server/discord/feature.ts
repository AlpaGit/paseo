import { homedir } from "node:os";
import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import {
  answerDraft,
  discordSettings,
  discordStatus,
  DRAFT_ROW,
  draftSchema,
  listAllowedChats,
  removeAllowedChat,
} from "../../shared/discord/contracts.js";
import { resolveHome } from "../accounts/store.js";
import { HistoryStore } from "../history/store.js";
import { Discord } from "./discord.js";
import type { DraftCards } from "./drafts.js";

const SHARED_PORT = 47622;
const PLUGIN = "alpa";

function draftCards(paseoHome: string, paseo: PluginHandlerContext["paseo"]): DraftCards {
  const cardId = (id: string) => `discord-${id}`;
  return {
    read(agentId, id) {
      const store = HistoryStore.open(paseoHome);
      try {
        return draftSchema.nullable().parse(store.card(agentId, PLUGIN, cardId(id)));
      } finally {
        store.close();
      }
    },
    async write(agentId, data) {
      await paseo.agents
        .ref(agentId)
        .timeline.append({ type: "plugin", id: cardId(data.id), ...DRAFT_ROW, data });
    },
  };
}

export function contributeDiscord(server: PluginServerContext): PluginCleanup {
  const paseoHome = resolveHome(process.env);
  const discord = new Discord({
    home: homedir(),
    paseoHome,
    // The bridge's own variable, so moving it moves both ends.
    sharedPort: Number(process.env.DISCORD_MCP_PORT) || SHARED_PORT,
  });
  const settings = server.registerSettings(discordSettings);
  const apply = (state: Awaited<ReturnType<typeof settings.read>>) => {
    discord.isEnabled = state.status === "ready" && state.values.enabled;
    discord.asksBeforeSending = state.status !== "ready" || state.values.askBeforeSending;
  };
  const ready = settings.read().then(apply);
  ready.catch((error: unknown) => console.warn("[discord] settings", error));
  settings.subscribe(apply);

  server.addHook("agent.open.before", async ({ request }) => {
    await ready;
    const tools = await discord.tools();
    return tools.length > 0 ? { ...request, tools: [...request.tools, ...tools] } : undefined;
  });
  // Paseo folds a finished turn above its last reply, so a card waits for the end to stay in sight.
  server.addHook("agent.turn.after", async ({ agent }, { paseo }) => {
    const cards = draftCards(paseoHome, paseo);
    for (const draft of discord.takeDrafts(agent.id)) await cards.write(agent.id, draft);
  });
  server.handle(discordStatus, async () => {
    await ready;
    return { link: await discord.link() };
  });
  server.handle(answerDraft, async (input, { paseo }) => {
    await ready;
    return { outcome: await discord.answerDraft(input, draftCards(paseoHome, paseo)) };
  });
  // Archived, a chat is over: brought back, it asks again.
  server.addHook("agent.archive.after", ({ agent }) => discord.allowedChats.remove(agent.id));
  server.handle(listAllowedChats, async (_input, { paseo }) => {
    const chats: { agentId: string; title: string }[] = [];
    for (const agentId of await discord.allowedChats.list()) {
      const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
      if (agent) chats.push({ agentId, title: agent.title ?? agentId });
      else await discord.allowedChats.remove(agentId);
    }
    return { chats };
  });
  server.handle(removeAllowedChat, async ({ agentId }) => {
    await discord.allowedChats.remove(agentId);
    return {};
  });
  return () => {
    discord.isEnabled = false;
  };
}
