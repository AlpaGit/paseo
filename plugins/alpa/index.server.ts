import type { PluginServerContext } from "@getpaseo/plugin/server";
import { contributeAccess } from "./server/access/feature.js";
import { contributeAccounts } from "./server/accounts/feature.js";
import { contributeDecisions } from "./server/decisions/feature.js";
import { contributeFork } from "./server/fork/feature.js";
import { contributeDiscord } from "./server/discord/feature.js";
import { contributeHistory } from "./server/history/feature.js";
import { contributeImages } from "./server/images/feature.js";
import { contributeImport } from "./server/import/feature.js";
import { contributeSkills } from "./server/skills/feature.js";
import { contributeRooms } from "./server/rooms/feature.js";
import { contributeGoal } from "./server/goal/feature.js";
import { contributeSwitch } from "./server/switch/feature.js";
import { contributeTidy } from "./server/tidy/feature.js";
import { withOwnPaseo } from "./server/own-paseo.js";
import { contributeStart } from "./server/start.js";

/** One line per feature. A feature owns its folder in server/, client/ and shared/. */
const features = [
  contributeAccess,
  contributeAccounts,
  contributeDecisions,
  contributeFork,
  contributeHistory,
  contributeDiscord,
  contributeImport,
  contributeImages,
  contributeSkills,
  contributeRooms,
  contributeGoal,
  // After the import, which it leads.
  contributeSwitch,
  // After the import, which it watches.
  contributeTidy,
  contributeStart,
];

export default function contribute(context: PluginServerContext) {
  const server = withOwnPaseo(context);
  const cleanups = features.map((feature) => feature(server));
  return async () => {
    await Promise.all(cleanups.map((cleanup) => cleanup()));
  };
}
