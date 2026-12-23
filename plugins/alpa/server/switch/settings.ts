import { cp, readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { AppSettings } from "../../shared/switch/contracts.js";
import { chatConfig, type ProviderEntry } from "../import/catalog.js";
import type { Header } from "../import/format.js";
import { cliOf } from "../import/plan.js";

type Paseo = PluginHandlerContext["paseo"];

/** a1pa's model presets become agent profiles; one the user has here under the same name stays. */
async function carryPresets(
  paseo: Paseo,
  header: Header,
  catalog: readonly ProviderEntry[],
): Promise<void> {
  const { config } = await paseo.config.get();
  const own = config.agentProfiles ?? [];
  const names = new Set(own.map(({ name }) => name));
  const carried = header.presets
    .filter(({ name }) => !names.has(name))
    .map(({ name, connector, model, effort, mode, when }) => {
      const provider = cliOf(header, connector);
      const pick = effort ? { connector, model, effort } : { connector, model };
      const {
        model: id,
        modeId,
        thinkingOptionId,
      } = chatConfig(provider, pick, mode ?? undefined, catalog);
      return {
        id: `a1pa-${name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-")}`,
        name,
        provider,
        model: id,
        modeId,
        thinkingOptionId,
        notes: when || undefined,
      };
    });
  if (carried.length > 0) await paseo.config.patch({ agentProfiles: [...own, ...carried] });
}

/** What the user has every agent told, after what they have it told here. */
async function carryRules(paseo: Paseo, { settings: { rules } }: Header): Promise<void> {
  if (typeof rules !== "string" || rules.trim() === "") return;
  const { config } = await paseo.config.get();
  const own = config.appendSystemPrompt ?? "";
  if (own.includes(rules)) return;
  await paseo.config.patch({ appendSystemPrompt: [own, rules].filter(Boolean).join("\n\n") });
}

/** The user's own skills, each a folder; one of the same name here stays. */
async function carrySkills(header: Header, home: string): Promise<void> {
  const from = header.settings.skills_folder;
  if (typeof from !== "string") return;
  for (const name of await readdir(from).catch(() => [])) {
    const source = path.join(from, name);
    if (!(await stat(path.join(source, "SKILL.md")).catch(() => null))) continue;
    await cp(source, path.join(home, "alpa", "skills", name), {
      recursive: true,
      force: false,
      errorOnExist: false,
    });
  }
}

/** Writes one of this plugin's settings, unless the user chose it here already. */
export type SettingWriter = (id: string, values: Record<string, unknown>) => Promise<void>;

export async function carrySettings(
  paseo: Paseo,
  header: Header,
  options: { home: string; catalog: readonly ProviderEntry[]; write: SettingWriter },
): Promise<void> {
  const { home, catalog, write } = options;
  await carryPresets(paseo, header, catalog);
  await carryRules(paseo, header);
  await carrySkills(header, home);
  const { auto_answers: auto } = header.settings;
  if (typeof auto === "boolean") await write("decisions", { auto });
}

/** What the app itself keeps, on each device: the one the user looks at takes it. */
export function appSettingsOf({ settings }: Pick<Header, "settings">): AppSettings {
  const { theme, language, notifications } = settings;
  const themes: Readonly<Record<string, AppSettings["theme"]>> = {
    dark: "dark",
    light: "light",
    system: "auto",
  };
  const languages: Readonly<Record<string, string>> = { french: "fr", english: "en" };
  return {
    theme: themes[String(theme)] ?? null,
    language: languages[String(language)] ?? null,
    notifications: typeof notifications === "boolean" ? notifications : null,
  };
}
