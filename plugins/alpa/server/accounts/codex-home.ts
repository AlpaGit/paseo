import type { SharedSetup } from "./shared-home.js";

/** Codex has only CODEX_HOME. What is shared is what a1pa shares between its ChatGPT accounts. */
export const CODEX_SETUP: SharedSetup = {
  stores: ["sessions", "archived_sessions", "sqlite", "shell_snapshots", "thread-writer-locks"],
  files: ["config.toml", "AGENTS.md", "AGENTS.override.md", "hooks.json"],
  folders: ["rules", "skills", "prompts"],
  logins: ["auth.json"],
};
