import type { PluginClientContext } from "@getpaseo/plugin/client";
import { contributeAccess } from "./client/access/feature.js";
import { contributeAccounts } from "./client/accounts/feature.js";
import { contributeDecisions } from "./client/decisions/feature.js";
import { contributeDiscord } from "./client/discord/feature.js";
import { contributeHistory } from "./client/history/feature.js";
import { contributeImages } from "./client/images/feature.js";
import { contributeImport } from "./client/import/feature.js";
import { contributeSkills } from "./client/skills/feature.js";
import { contributeSwitch } from "./client/switch/feature.js";
import { contributeTidy } from "./client/tidy/feature.js";
import { contributeRooms } from "./client/rooms/feature.js";
import { contributeGoal } from "./client/goal/feature.js";

/** One line per feature. A feature owns its folder in server/, client/ and shared/. */
const features = [
  contributeAccounts,
  contributeAccess,
  contributeDecisions,
  contributeDiscord,
  contributeHistory,
  contributeImport,
  contributeSwitch,
  contributeImages,
  contributeSkills,
  contributeTidy,
  contributeRooms,
  contributeGoal,
];

export default function contribute(client: PluginClientContext) {
  const cleanups = features.map((feature) => feature(client));
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
