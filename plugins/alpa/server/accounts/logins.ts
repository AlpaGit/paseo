import path from "node:path";
import type { AccountKind } from "../../shared/accounts/contracts.js";
import { KIND_PROVIDER } from "../../shared/accounts/names.js";
import { userHome } from "./shared-home.js";
import { isDefaultAccount, type Account } from "./store.js";

/**
 * Logins given by environment, which would win over the account the user chose. OPENAI_API_KEY is not
 * one: Codex signs in with it only when asked to, and the user's own programs may need it.
 */
const ENV_LOGINS: Record<AccountKind, readonly string[]> = {
  claude: [
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
    "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR",
    "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_IDENTITY_TOKEN",
    "ANTHROPIC_IDENTITY_TOKEN_FILE",
    "ANTHROPIC_PROFILE",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
    "CLAUDE_CODE_USE_GATEWAY",
    "CLAUDE_CODE_USE_ANTHROPIC_AWS",
    "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
    "CLAUDE_CODE_USE_MANTLE",
  ],
  codex: ["CODEX_API_KEY", "CODEX_ACCESS_TOKEN"],
  google: ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENAI_USE_VERTEXAI", "AGY_ADC_AUTH"],
};
/** The folder that holds a login, for the CLI that would read another account's from it. */
const LOGIN_FOLDERS = ["CLAUDE_SECURESTORAGE_CONFIG_DIR"];
/** Read by plugins/antigravity-provider/server/gemini-dir.ts: agy takes its folder from a flag. */
export const GEMINI_DIR_ENV = "PASEO_AGY_GEMINI_DIR";
/** The same for a launch that names no account, set on the daemon itself. */
export const GEMINI_DIR_FALLBACK_ENV = "PASEO_AGY_GEMINI_DIR_FALLBACK";

/**
 * What a process needs to run on `account`.
 *
 * Claude Code reads its login from CLAUDE_SECURESTORAGE_CONFIG_DIR when set (`.credentials.json`
 * there, or the Keychain item named after that folder on macOS) and everything else from
 * CLAUDE_CONFIG_DIR: settings, sessions, skills. Checked on Windows with Claude Code 2.1.354. Codex
 * and Google's agy need a folder of their own, see shared-home.ts.
 *
 * The other logins are emptied whether the daemon has them or not: this environment goes last, over
 * the provider entry's and the chat's own, which this function cannot see.
 */
export function accountEnv(account: Account, folder: string): Record<string, string> {
  if (account.kind === "google") {
    // Said for the CLI's own login too: the daemon may name a folder for the others, see google.ts.
    if (isDefaultAccount(account)) return { [GEMINI_DIR_ENV]: "" };
    return { [GEMINI_DIR_ENV]: folder, ...noLogins("google") };
  }
  if (isDefaultAccount(account)) return {};
  if (account.kind === "codex") return { CODEX_HOME: folder, ...noLogins("codex") };
  return { CLAUDE_SECURESTORAGE_CONFIG_DIR: folder, ...noLogins("claude") };
}

function noLogins(kind: AccountKind): Record<string, string> {
  return Object.fromEntries(ENV_LOGINS[kind].map((key) => [key, ""]));
}

/** The environment of the CLI's own sign-in, which writes the login where `accountEnv` reads it. */
export function loginEnv(
  account: Account,
  folder: string,
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const next = { ...env };
  for (const key of [...ENV_LOGINS[account.kind], ...LOGIN_FOLDERS]) delete next[key];
  if (isDefaultAccount(account)) return next;
  if (account.kind === "google") return { ...next, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1" };
  return { ...next, [account.kind === "codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR"]: folder };
}

/** The environment the user's own provider entry sets over the daemon's. */
export function providerEnv(
  kind: AccountKind,
  providers: Record<string, unknown> | undefined,
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const own = (providers?.[KIND_PROVIDER[kind]] as { env?: NodeJS.ProcessEnv } | undefined)?.env;
  return { ...env, ...own };
}

/** Where the CLI's own login, sessions and configuration are. */
export function codexHome(env: NodeJS.ProcessEnv): string {
  return env.CODEX_HOME || path.join(userHome(env), ".codex");
}

/** The command Paseo runs for a CLI: the one set in its provider entry, else its name. */
export function cliCommand(
  kind: "claude" | "codex",
  providers: Record<string, unknown> | undefined,
): [string, ...string[]] {
  const command = (providers?.[kind] as { command?: unknown } | undefined)?.command;
  if (
    Array.isArray(command) &&
    command.length > 0 &&
    command.every((part) => typeof part === "string")
  )
    return command as [string, ...string[]];
  return [kind];
}
