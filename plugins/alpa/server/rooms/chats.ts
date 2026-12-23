import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { IMPORT_KEY } from "../../shared/import/contracts.js";
import type { Chat } from "./members.js";

type Paseo = PluginHandlerContext["paseo"];

/** Paseo's label for the agent that started another. */
const PARENT_LABEL = "paseo.parent-agent-id";
const PAGE = 200;

/** The chats that are not archived, without the hidden background ones. */
export async function listChats(paseo: Paseo): Promise<Map<string, Chat>> {
  const chats = new Map<string, Chat>();
  let cursor: string | null = null;
  do {
    const page: Awaited<ReturnType<Paseo["agents"]["list"]>> = await paseo.agents.list({
      page: { limit: PAGE, ...(cursor ? { cursor } : {}) },
    });
    for (const { agent, project } of page.entries)
      chats.set(agent.id, {
        id: agent.id,
        title: agent.title,
        createdAt: agent.createdAt,
        isWorking: agent.status === "running",
        parentId: agent.labels[PARENT_LABEL]?.trim() || null,
        project: project && { key: project.projectKey, name: project.projectName },
        isImported: agent.metadata?.[IMPORT_KEY] !== undefined,
      });
    cursor = page.pageInfo.hasMore ? page.pageInfo.nextCursor : null;
  } while (cursor);
  return chats;
}
