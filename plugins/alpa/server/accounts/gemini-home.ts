import path from "node:path";
import { userHome, type SharedSetup } from "./shared-home.js";

const APP = "antigravity-cli";

/** Where agy looks for the token of a folder told not to use the system's credential store. */
export const GOOGLE_TOKEN = path.join(APP, "antigravity-oauth-token");

/**
 * Google's Antigravity CLI. The configuration is what a1pa shares between its Google accounts. The
 * sessions are shared too: another account opens one and sends its whole history (checked with agy
 * 1.6.2 against a fake Google).
 */
export const GEMINI_SETUP: SharedSetup = {
  stores: [`${APP}/conversations`, `${APP}/brain`, `${APP}/annotations`],
  files: ["GEMINI.md", "config/mcp_config.json", "config/config.json", `${APP}/settings.json`],
  folders: ["config/skills", "config/plugins", "config/workflows", "config/global_workflows"],
  logins: [GOOGLE_TOKEN],
};

/**
 * What agy lets grow beside the login, and never sorts out: 20 KB of log for each start alone
 * (agy 1.6.2). A folder that has to be on the login's disk keeps none of it, see `prepareAccount`.
 */
export const GEMINI_GROWTH: SharedSetup = {
  stores: [
    "log",
    "crashes",
    "cache",
    "implicit",
    "scratch",
    "worktrees",
    "sidecar_data",
    "browser_recordings",
    "html_artifacts",
    "computer_knowledge",
    "mcp",
  ].map((name) => `${APP}/${name}`),
  files: [],
  folders: [],
  logins: [],
};

export function geminiHome(env: NodeJS.ProcessEnv): string {
  return path.join(userHome(env), ".gemini");
}

/** The one place of every Google account's sessions: `conversations/<id>.db` and `brain/<id>`. */
export function googleSessionFolder(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(geminiHome(env), APP);
}
