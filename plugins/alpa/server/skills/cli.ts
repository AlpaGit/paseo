import { readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * Providers whose sessions may drop the instructions a plugin appends, although Paseo reports that
 * they take them: ACP has no field for them. Antigravity takes them only when its agy says so.
 */
const MAY_DROP_INSTRUCTIONS = new Set([
  "antigravity",
  "fx",
  "goose",
  "hermes",
  "hoplite",
  "mistral-vibe",
]);

export function takesInstructions(provider: string, appendSystemPrompt: boolean): boolean {
  return appendSystemPrompt && !MAY_DROP_INSTRUCTIONS.has(provider);
}

/** The names of the skills an agent's CLI lists by itself, from the folders it reads. */
export async function skillsOfCli(
  provider: string,
  cwd: string,
  env: Readonly<Record<string, string>>,
  home = os.homedir(),
): Promise<Set<string>> {
  const claude = env.CLAUDE_CONFIG_DIR ?? process.env.CLAUDE_CONFIG_DIR;
  const claudeFolders = [claude ?? path.join(home, ".claude"), path.join(cwd, ".claude")];
  const others = [".agents", ".codex", ".gemini/config"].map((folder) => path.join(home, folder));
  const folders = provider.startsWith("claude")
    ? claudeFolders
    : [...claudeFolders, ...others, path.join(cwd, ".agents")];
  const names = await Promise.all(
    folders.map((folder) => readdir(path.join(folder, "skills")).catch(() => [])),
  );
  return new Set(names.flat());
}
