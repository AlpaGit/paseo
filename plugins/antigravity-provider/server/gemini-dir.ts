import path from "node:path";
import type { ProviderLaunch } from "@getpaseo/plugin/server/provider";

/** The Gemini folder a launch runs in, which holds its Google sign-in. Unset or empty: agy's own. */
export const GEMINI_DIR_ENV = "PASEO_AGY_GEMINI_DIR";
/**
 * The folder of a launch that names none. Read from this process at each launch: Paseo keeps the
 * environment a provider first connected with, which would miss a later change.
 */
export const GEMINI_DIR_FALLBACK_ENV = "PASEO_AGY_GEMINI_DIR_FALLBACK";

/**
 * agy takes its folder from a flag only (checked with 1.6.2), and Paseo gives a session its account
 * through the environment. The token then lives in that folder, not in the system's credential
 * store, which holds one for the whole machine.
 */
export function withGeminiDir(launch: ProviderLaunch): ProviderLaunch {
  const directory = launch.env[GEMINI_DIR_ENV] ?? process.env[GEMINI_DIR_FALLBACK_ENV];
  if (!directory) return launch;
  const acp = Math.max(launch.args.indexOf("acp"), 0);
  return {
    command: launch.command,
    args: [...launch.args.slice(0, acp), "--gemini_dir", directory, ...launch.args.slice(acp)],
    env: {
      ...launch.env,
      ANTIGRAVITY_HOME: path.join(directory, "antigravity-cli"),
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
    },
  };
}
