import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { imagesSettings } from "../../shared/images/contracts.js";
import { googleSessionFolder } from "../accounts/gemini-home.js";
import { isGoogleSignedIn } from "../accounts/google.js";
import { alpaHost } from "../accounts/host.js";
import { NEVER_READ } from "../accounts/usage.js";
import { accountKind } from "../../shared/accounts/names.js";
import { accountStore } from "../accounts/store.js";
import { importHost } from "../import/host.js";
import { whenDaemonStarts } from "../start.js";
import { AgyImages, OWN_TOOL_NOTE } from "./agy-own.js";
import { ImageMakers } from "./makers.js";
import { imageStore } from "./store.js";
import { generateImageTool, showImageTool } from "./tools.js";

function warn(what: string) {
  return (error: unknown) => console.warn(`[images] ${what}`, error);
}

export function contributeImages(server: PluginServerContext): PluginCleanup {
  const store = imageStore();
  const { env } = process;
  const accounts = accountStore();
  const settings = server.registerSettings(imagesSettings);
  const makers = new ImageMakers({
    store: accounts,
    env,
    host: alpaHost,
    readFirst: async () => {
      const state = await settings.read();
      return state.status === "ready" ? state.values.first : "google";
    },
    isAgySignedIn: async (account) =>
      isGoogleSignedIn(account, (await accounts.reading(account.id)) ?? NEVER_READ, {
        host: alpaHost(),
        store: accounts,
        env,
      }),
  });
  // The stored record, not what the API shows: a chat it hides still has its images.
  const find = (agentId: string) => importHost().record(agentId);
  const showImage = showImageTool(store, find);
  const generateImage = generateImageTool(store, makers, find);

  server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    // Nobody sees a background agent's chat.
    if (request.background || !request.capabilities.tools) return;
    const makes = await makers.exist(paseo, request.metadata).catch((error: unknown) => {
      warn("could not read the accounts that make images")(error);
      return false;
    });
    const tools = makes ? [showImage, generateImage] : [showImage];
    const isAgy = accountKind(request.provider) === "google";
    return {
      ...request,
      tools: [...request.tools, ...tools],
      ...(makes && isAgy
        ? { appendSystemPrompt: [...(request.appendSystemPrompt ?? []), OWN_TOOL_NOTE] }
        : {}),
    };
  });

  const agyImages = new AgyImages({ store, find, sessions: googleSessionFolder(env) });
  server.addHook("agent.turn.before", async ({ agent }) => {
    if (accountKind(agent.provider) === "google") agyImages.turnStarted(agent.id);
  });
  server.addHook("agent.turn.after", async ({ agent }, { paseo }) => {
    if (accountKind(agent.provider) === "google") await agyImages.turnEnded(paseo, agent);
  });

  // Chats deleted by hand: the ones deleted on their own let go of their images at once.
  return whenDaemonStarts(() => {
    store
      .sweep(async (agentId) => (await find(agentId)) !== null)
      .catch(warn("could not look for images nobody shows"));
  });
}
