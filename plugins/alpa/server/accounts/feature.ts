import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  addAccount,
  cancelLogin,
  followLogin,
  listAccounts,
  removeAccount,
  submitLoginCode,
  switchAccount,
  switchingSettings,
  updateAccount,
  type AccountKind,
} from "../../shared/accounts/contracts.js";
import type { PluginHookContext } from "@getpaseo/plugin/server";
import { CODEX_SETUP } from "./codex-home.js";
import { GEMINI_SETUP, geminiHome } from "./gemini-home.js";
import {
  agyCommand,
  followSignedInAccount,
  isGoogleSignedIn,
  refreshGoogleModels,
} from "./google.js";
import { alpaHost } from "./host.js";
import { startClaudeLogin, startCodexLogin, startGoogleLogin } from "./login-process.js";
import { LoginSessions } from "./login-sessions.js";
import { cliCommand, codexHome, loginEnv, providerEnv } from "./logins.js";
import { whenDaemonStarts } from "../start.js";
import { AccountsRuntime } from "./runtime.js";
import { prepareHome, removeHome, type SharedSetup } from "./shared-home.js";
import { accountStore, isDefaultAccount } from "./store.js";
import { UsageReader } from "./usage.js";

const SETUPS: Record<AccountKind, SharedSetup> = {
  claude: { stores: [], files: [], folders: [], logins: [".credentials.json"] },
  codex: CODEX_SETUP,
  google: GEMINI_SETUP,
};

function log(message: string, error: unknown): void {
  console.warn(`[accounts] ${message}`, error);
}

export function contributeAccounts(server: PluginServerContext): PluginCleanup {
  const env = process.env;
  const store = accountStore();
  let api: PluginHookContext["paseo"] | null = null;
  const usage = new UsageReader({
    host: alpaHost,
    store,
    signedIn: async (account, previous) =>
      account.kind !== "google" ||
      isGoogleSignedIn(account, previous, { host: alpaHost(), store, env }),
    onRead: (account) => {
      if (account.kind === "google") void followGoogle();
    },
  });
  let following: Promise<void> = Promise.resolve();
  /** One at a time: several accounts are read together, and the models are worth one reading. */
  function followGoogle(modelsChanged = false): Promise<void> {
    following = following.then(() => followGoogleNow(modelsChanged));
    return following;
  }
  async function followGoogleNow(modelsChanged: boolean): Promise<void> {
    try {
      const moved = await followSignedInAccount(store, env);
      if ((moved || modelsChanged) && api) await refreshGoogleModels(api);
    } catch (error) {
      log("could not read the models of the Google accounts", error);
    }
  }
  void followGoogle();
  const settings = server.registerSettings(switchingSettings);
  const logins = new LoginSessions();
  const runtime = new AccountsRuntime({
    store,
    usage,
    env,
    now: Date.now,
    settings: async () => {
      const state = await settings.read();
      return state.status === "ready" ? state.values : switchingSettings.schema.parse({});
    },
    log,
  });

  function attach(paseo: PluginHookContext["paseo"]): void {
    api ??= paseo;
    runtime.attach(paseo);
  }
  const stopWaiting = whenDaemonStarts(attach);

  server.addHook("agent.create.before", async ({ request }, { paseo }) => {
    attach(paseo);
    return runtime.beforeCreate(request);
  });
  server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    attach(paseo);
    return runtime.beforeOpen(request, paseo);
  });
  server.addHook("agent.turn.before", async ({ agent }) => runtime.turnStarted(agent.id));
  // Not awaited: a move and its resume can outlast the 30 seconds Paseo gives a hook.
  server.addHook("agent.turn.after", async (event, { paseo }) => {
    void runtime
      .turnEnded(event, paseo)
      .catch((error: unknown) => log("could not follow up on a turn", error));
  });
  server.addHook("agent.close.after", async ({ agent }) => runtime.closed(agent.id));
  server.addHook("agent.archive.after", async ({ agent }) => runtime.archived(agent.id));

  server.handle(listAccounts, (request, { paseo }) => {
    attach(paseo);
    return runtime.views(request);
  });
  server.handle(addAccount, async ({ kind, name }) => ({ id: (await store.add(kind, name)).id }));
  server.handle(updateAccount, async ({ id, ...patch }) => {
    await store.update(id, patch);
    return {};
  });
  server.handle(removeAccount, async ({ id, cutTurns = false }, { paseo }) => {
    const account = await store.find(id);
    if (!account || isDefaultAccount(account)) throw new Error("This account cannot be removed");
    const erase = async () => {
      logins.cancel(id);
      await store.remove(id);
      // Before the folder goes: the models may be read from it.
      if (account.kind === "google") await followGoogle();
      await removeHome(SETUPS[account.kind], store.folder(id));
    };
    return { working: await runtime.remove(paseo, account, { cutTurns, erase }) };
  });
  server.handle(switchAccount, async ({ agentId, accountId }, { paseo }) => ({
    applied: await runtime.switchTo(paseo, agentId, accountId),
  }));

  server.handle(followLogin, ({ accountId, method }, { paseo, push, signal }) => {
    const stop = logins.follow(
      accountId,
      async (onView) => {
        const account = await store.find(accountId);
        if (!account) throw new Error("Unknown account");
        const { config } = await paseo.config.get();
        const folder = store.folder(account.id);
        const own = providerEnv(account.kind, config.providers, env);
        const added = !isDefaultAccount(account);
        if (added && account.kind === "codex")
          await prepareHome(CODEX_SETUP, codexHome(own), folder);
        if (added && account.kind === "google")
          await prepareHome(GEMINI_SETUP, geminiHome(env), folder);
        const input = {
          env: loginEnv(account, folder, own),
          onView: (view: Parameters<typeof onView>[0]) => {
            if (view.state === "done") usage.signedInAgain(account.id);
            onView(view);
            if (view.state === "done" && account.kind === "google") void followGoogle(true);
          },
        };
        switch (account.kind) {
          case "claude":
            return startClaudeLogin({ ...input, command: cliCommand("claude", config.providers) });
          case "codex":
            return startCodexLogin({
              ...input,
              command: cliCommand("codex", config.providers),
              method,
            });
          case "google":
            return startGoogleLogin({
              ...input,
              command: await agyCommand(alpaHost()),
              folder: added ? folder : null,
              method,
            });
        }
      },
      (view) => void push(view),
    );
    signal.addEventListener("abort", stop, { once: true });
  });
  server.handle(submitLoginCode, async ({ accountId, code }) => ({
    error: await logins.submitCode(accountId, code),
  }));
  server.handle(cancelLogin, async ({ accountId }) => {
    logins.cancel(accountId);
    return {};
  });

  return () => {
    stopWaiting();
    runtime.dispose();
    logins.dispose();
  };
}
