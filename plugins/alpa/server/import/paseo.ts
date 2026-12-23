import { setTimeout } from "node:timers/promises";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { cliSchema } from "../../shared/import/contracts.js";
import { listChats } from "../rooms/chats.js";
import type { ProviderEntry } from "./catalog.js";

type Paseo = Pick<PluginHandlerContext["paseo"], "providers" | "agents">;

const CATALOG_WAIT_MS = 15_000;
const CATALOG_POLL_MS = 500;

function isLoading({ provider, status }: ProviderEntry): boolean {
  return status === "loading" && cliSchema.safeParse(provider).success;
}

export async function catalogOf(paseo: Paseo): Promise<readonly ProviderEntry[]> {
  return (await paseo.providers.snapshot()).entries;
}

/** The catalog once Paseo has read the CLIs' models, which it does after its start. */
export async function readCatalog(paseo: Paseo): Promise<readonly ProviderEntry[]> {
  const until = Date.now() + CATALOG_WAIT_MS;
  let entries = await catalogOf(paseo);
  while (Date.now() < until && entries.some(isLoading)) {
    await setTimeout(CATALOG_POLL_MS);
    entries = await catalogOf(paseo);
  }
  return entries;
}

/** The key of the project agents are in, as they say it: it is Paseo's own affair. */
export function projectKeyOf(paseo: Paseo) {
  return async (agentIds: readonly string[]): Promise<string | null> => {
    const chats = await listChats(paseo as PluginHandlerContext["paseo"]);
    return agentIds.map((id) => chats.get(id)?.project?.key).find(Boolean) ?? null;
  };
}
