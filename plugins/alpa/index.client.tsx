import type { PluginClientContext } from "@getpaseo/plugin/client";
import { contributeAccounts } from "./client/accounts/feature.js";
import { contributeDecisions } from "./client/decisions/feature.js";
import { contributeDiscord } from "./client/discord/feature.js";
import { contributeImport } from "./client/import/feature.js";
import { contributeSkills } from "./client/skills/feature.js";

/** One line per feature. A feature owns its folder in server/, client/ and shared/. */
const features = [
  contributeAccounts,
  contributeDecisions,
  contributeDiscord,
  contributeImport,
  contributeSkills,
];

export default function contribute(client: PluginClientContext) {
  const cleanups = features.map((feature) => feature(client));
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
