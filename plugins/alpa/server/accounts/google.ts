import { stat } from "node:fs/promises";
import path from "node:path";
import { execCommand } from "@getpaseo/plugin/server";
import type { PluginHookContext } from "@getpaseo/plugin/server";
import { fallbackAccount, KIND_PROVIDER } from "../../shared/accounts/names.js";
import { GOOGLE_TOKEN } from "./gemini-home.js";
import { joinGoogleLogin, prepareAccount } from "./homes.js";
import type { AlpaHost, HostLaunch } from "./host.js";
import { codexHome, GEMINI_DIR_FALLBACK_ENV } from "./logins.js";
import { isDefaultAccount, type Account, type AccountStore, type Reading } from "./store.js";

const STATUS_TIMEOUT_MS = 10_000;

/** What precedes agy's `acp` subcommand, which is agy itself for a command the user configured. */
function base(launch: HostLaunch): [string, ...string[]] {
  const acp = launch.args.indexOf("acp");
  return [launch.command, ...launch.args.slice(0, Math.max(acp, 0))];
}

export async function agyCommand(host: AlpaHost | null): Promise<[string, ...string[]]> {
  const launch = await host?.launch(KIND_PROVIDER.google).catch(() => null);
  return launch ? base(launch) : ["agy"];
}

/** agy's own login is in the system's credential store: only agy can say whether it is there. */
async function isAgySignedIn(host: AlpaHost | null, env: NodeJS.ProcessEnv): Promise<boolean> {
  const [command, ...prefix] = await agyCommand(host);
  try {
    await execCommand(command, [...prefix, "login", "--status"], {
      env: { ...env, AGY_CLI_NONINTERACTIVE_HEADLESS: "1" },
      timeout: STATUS_TIMEOUT_MS,
    });
    return true;
  } catch (error) {
    const { code, stderr } = error as { code?: unknown; stderr?: string };
    // Unable to check, offline for one, is not signed out.
    return code !== "ENOENT" && !/not signed in/i.test(stderr ?? "");
  }
}

export async function isGoogleSignedIn(
  account: Account,
  previous: Reading,
  context: { host: AlpaHost | null; store: AccountStore; env: NodeJS.ProcessEnv },
): Promise<boolean> {
  if (isDefaultAccount(account))
    return previous.state === "ready" || isAgySignedIn(context.host, context.env);
  await joinGoogleLogin(context.store, account);
  const token = path.join(context.store.folder(account.id), GOOGLE_TOKEN);
  return stat(token).then(
    (file) => file.isFile(),
    () => false,
  );
}

/**
 * Paseo asks agy for its models without any chat, so on agy's own login. While that one is signed
 * out, this points those launches at an account that is not; each chat still names its own. True when the models have to be read again.
 */
export async function followSignedInAccount(
  store: AccountStore,
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  const accounts = (await store.standings("google")).filter(({ id }) => !store.uses.isClosed(id));
  const fallback = fallbackAccount(accounts, "google");
  const account = fallback && !isDefaultAccount(fallback) ? await store.find(fallback.id) : null;
  const folder = account ? store.folder(account.id) : undefined;
  if (env[GEMINI_DIR_FALLBACK_ENV] === folder) return false;
  if (account) {
    await prepareAccount(store, account, { env, codexHome: async () => codexHome(env) });
    env[GEMINI_DIR_FALLBACK_ENV] = folder;
  } else {
    delete env[GEMINI_DIR_FALLBACK_ENV];
  }
  return true;
}

export async function refreshGoogleModels(paseo: PluginHookContext["paseo"]): Promise<void> {
  await paseo.providers.refresh({ providers: [KIND_PROVIDER.google] });
}
