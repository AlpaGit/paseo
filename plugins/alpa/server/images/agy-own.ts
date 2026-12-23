import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { PluginHandlerContext, PluginHookAgent } from "@getpaseo/plugin/server";
import { z } from "zod";
import { parentsOf, type FindAgent } from "./parents.js";
import type { ImageStore } from "./store.js";
import { showImages } from "./tools.js";

/** agy has a tool of the same name, whose image Paseo is never told about. */
export const OWN_TOOL_NOTE =
  "To make an image, call the generate_image tool of the paseo MCP server, never your own tool of the same name: the user sees and keeps only what the first one makes.";

/** What agy names an image its own tool made: the name the model gave, then the time. */
const MADE = /_(\d{13})\.(?:png|jpe?g|webp)$/;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const persistenceSchema = z.object({
  sessionId: z.string().optional(),
  metadata: z
    .object({
      pluginProviderPersistence: z
        .object({ data: z.object({ sessionId: z.string() }).optional() })
        .optional(),
    })
    .optional(),
});

/** The images a Google chat made with agy's own tool all the same, shown at the end of the turn. */
export class AgyImages {
  private readonly started = new Map<string, number>();

  constructor(
    private readonly deps: {
      store: ImageStore;
      find: FindAgent;
      /** agy's data folder, where every session keeps what it makes. */
      sessions: string;
    },
  ) {}

  turnStarted(agentId: string): void {
    this.started.set(agentId, Date.now());
  }

  async turnEnded(paseo: PluginHandlerContext["paseo"], agent: PluginHookAgent): Promise<void> {
    const since = this.started.get(agent.id);
    this.started.delete(agent.id);
    if (since === undefined || agent.background) return;
    const { store, find, sessions } = this.deps;
    const sessionId = sessionOf((await find(agent.id))?.persistence);
    if (!sessionId) return;
    const folder = path.join(sessions, "brain", sessionId);
    const names = (await readdir(folder).catch(() => []))
      .filter((name) => Number(MADE.exec(name)?.[1] ?? 0) >= since)
      .sort();
    if (names.length === 0) return;
    const parents = await parentsOf(agent.parentAgentId, find);
    const files: string[] = [];
    for (const name of names) {
      const bytes = await readFile(path.join(folder, name));
      // The agent may have shown it itself.
      if (await store.shows(agent.id, bytes)) continue;
      const file = await store.keep(agent.id, bytes, parents);
      if (file) files.push(file);
    }
    if (files.length > 0) await showImages(paseo, agent.id, { files, caption: null, madeBy: null });
  }
}

/** The same place the deletion of old chats reads it, see ../tidy/sessions.ts. */
function sessionOf(persistence: unknown): string | null {
  const handle = persistenceSchema.safeParse(persistence).data;
  const id = handle?.metadata?.pluginProviderPersistence?.data?.sessionId ?? handle?.sessionId;
  return id && UUID.test(id) ? id : null;
}
