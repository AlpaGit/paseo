import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  listSkills,
  readSkill,
  removeSkill,
  saveSkill,
  skillsSettings,
} from "../../shared/skills/contracts.js";
import { resolveHome } from "../accounts/store.js";
import { unwrap } from "./header.js";
import { SkillLibrary } from "./library.js";
import { SkillsRuntime } from "./runtime.js";

export function contributeSkills(server: PluginServerContext): PluginCleanup {
  const settings = server.registerSettings(skillsSettings);
  const library = new SkillLibrary(resolveHome(process.env));
  const runtime = new SkillsRuntime({
    library,
    windows: process.platform === "win32",
    readChoices: async () => {
      const state = await settings.read();
      return state.status === "ready" ? state.values : { modes: {}, projects: {} };
    },
  });

  server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    // A helper no one sees has a prompt of its own, often for one small answer.
    if (request.background || request.purpose === "history") return;
    try {
      const { prompt, tool } = await runtime.open(paseo, request);
      return {
        ...request,
        ...(prompt ? { appendSystemPrompt: [...(request.appendSystemPrompt ?? []), prompt] } : {}),
        tools: tool ? [...request.tools, tool] : request.tools,
      };
    } catch (error) {
      // An agent without its skills is worth more than one that does not open.
      console.warn("[skills] this session opens without its skills:", error);
    }
  });

  server.handle(listSkills, async (input, { paseo }) => ({
    ...(await runtime.view(paseo, input)),
    folder: library.folder,
  }));
  server.handle(readSkill, async ({ name }) => {
    const skill = await library.find(name);
    if (!skill) throw new Error(`No skill "${name}"`);
    return { body: unwrap(skill.body), source: await library.source(skill) };
  });
  server.handle(saveSkill, async ({ name, source }) => ({
    error: await library.save(name, source),
  }));
  server.handle(removeSkill, async ({ name }) => {
    await library.remove(name);
    return {};
  });

  return () => {};
}
