import type { Cli } from "../../shared/import/contracts.js";
import type { Pick } from "./format.js";

/** What Paseo knows of a provider, as far as a chat's settings are matched with it. */
export interface ProviderEntry {
  provider: string;
  status?: string;
  models?: {
    id: string;
    thinkingOptions?: { id: string }[];
  }[];
}

export interface ChatConfig {
  modeId?: string;
  model?: string;
  thinkingOptionId?: string;
}

const MODES: Readonly<Record<string, Partial<Record<Cli, string>>>> = {
  full: { claude: "bypassPermissions", codex: "full-access", antigravity: "full-access" },
  plan: { claude: "plan", antigravity: "plan" },
  edits: { claude: "acceptEdits", codex: "auto", antigravity: "accept-edits" },
  auto: { claude: "auto", codex: "auto-review", antigravity: "auto" },
  supervised: { claude: "default", antigravity: "default" },
};

/**
 * A chat's model, effort and mode in Paseo's words. a1pa names Claude's models by family (`opus`):
 * the first of it that Paseo lists is the current one. What Paseo does not list is left to its
 * default, rather than kept to fail at the first message; a provider whose models Paseo has not
 * read yet is given a1pa's own word, which its CLI knows.
 */
export function chatConfig(
  provider: Cli,
  pick: Pick | undefined,
  mode: string | undefined,
  catalog: readonly ProviderEntry[],
): ChatConfig {
  const config: ChatConfig = {};
  // a1pa runs every agent with full access unless told otherwise.
  const modeId = MODES[mode ?? "full"]?.[provider];
  if (modeId) config.modeId = modeId;
  const models = catalog.find((entry) => entry.provider === provider)?.models ?? [];
  if (!pick) return config;
  if (models.length === 0) {
    return { ...config, model: pick.model, ...(pick.effort && { thinkingOptionId: pick.effort }) };
  }
  const model =
    models.find(({ id }) => id === pick.model) ??
    models.find(({ id }) => id.split(/[-.]/u).includes(pick.model));
  if (!model) return config;
  config.model = model.id;
  if (model.thinkingOptions?.some(({ id }) => id === pick.effort)) {
    config.thinkingOptionId = pick.effort;
  }
  return config;
}
