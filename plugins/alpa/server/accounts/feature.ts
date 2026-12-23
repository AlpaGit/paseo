import { z } from "zod";
import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  addAccount,
  cancelLogin,
  followLogin,
  listAccounts,
  removeAccount,
  stopWaiting,
  submitLoginCode,
  switchAccount,
  switchingSettings,
  updateAccount,
  type SwitchingSettings,
} from "../../shared/accounts/contracts.js";
import type { PluginHookContext } from "@getpaseo/plugin/server";
import {
  agyCommand,
  followSignedInAccount,
  isGoogleSignedIn,
  refreshGoogleModels,
} from "./google.js";
import { adoptFrom, listFromA1pa } from "./adopt.js";
import { AccountsNotReturnedError, provideForSwitch } from "./for-switch.js";
import {
  afterSignIn,
  eraseAccount,
  LoginNotReturnedError,
  ownLoginPlace,
  prepareAccount,
} from "./homes.js";
import { alpaHost } from "./host.js";
import { startClaudeLogin, startCodexLogin, startGoogleLogin } from "./login-process.js";
import { LoginSessions } from "./login-sessions.js";
import { cliCommand, codexHome, loginEnv, providerEnv } from "./logins.js";
import { whenDaemonStarts } from "../start.js";
import { AccountsRuntime } from "./runtime.js";
import { accountStore, isDefaultAccount, type Account } from "./store.js";
import { UsageReader } from "./usage.js";

function log(message: string, error: unknown): void {
  console.warn(`[accounts] ${message}`, error);
}

/** Paseo gives a plugin its settings to read; writing them goes through the RPC the app uses. */
async function writeSwitching(values: SwitchingSettings): Promise<void> {
  const host = alpaHost();
  const state = z
    .object({ revision: z.string() })
    .parse(await host?.call("settings.accounts.read", {}));
  await host?.call("settings.accounts.write", { revision: state.revision, values });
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
  async function signedIn(account: Account): Promise<void> {
    usage.signedInAgain(account.id);
    await afterSignIn(store, account).catch((error: unknown) =>
      log("could not share a new login with a1pa", error),
    );
    if (account.kind === "google") await followGoogle(true);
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
  const forgetStart = whenDaemonStarts(attach);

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
  async function remove(paseo: PluginHookContext["paseo"], account: Account, cutTurns: boolean) {
    const erase = async () => {
      logins.cancel(account.id);
      // Paseo may read its models on this account: it goes to another first.
      if (account.kind === "google") await followGoogle();
      await eraseAccount(store, account);
    };
    try {
      return await runtime.remove(paseo, account, { cutTurns, erase });
    } finally {
      if (account.kind === "google") await followGoogle();
    }
  }
  server.handle(removeAccount, async ({ id, cutTurns = false }, { paseo }) => {
    const account = await store.find(id);
    if (!account || isDefaultAccount(account)) throw new Error("This account cannot be removed");
    try {
      return { working: await remove(paseo, account, cutTurns) };
    } catch (error) {
      if (!(error instanceof LoginNotReturnedError)) throw error;
      log("an account was not removed", error);
      return { working: 0, isLoginHeld: true };
    }
  });
  server.handle(switchAccount, async ({ agentId, accountId }, { paseo }) => ({
    applied: await runtime.switchTo(paseo, agentId, accountId),
  }));

  server.handle(stopWaiting, async ({ agentId }, { paseo }) => {
    attach(paseo);
    return { stopped: await runtime.stopWaiting(agentId) };
  });

  server.handle(followLogin, ({ accountId, method }, { paseo, push, signal }) => {
    const stop = logins.follow(
      accountId,
      async (onView) => {
        const known = await store.find(accountId);
        if (!known) throw new Error("Unknown account");
        const account = await ownLoginPlace(store, known);
        const { config } = await paseo.config.get();
        const folder = store.folder(account.id);
        const own = providerEnv(account.kind, config.providers, env);
        const added = !isDefaultAccount(account);
        await prepareAccount(store, account, { env, codexHome: async () => codexHome(own) });
        const input = {
          env: loginEnv(account, folder, own),
          onView: (view: Parameters<typeof onView>[0]) => {
            onView(view);
            if (view.state === "done") void signedIn(account);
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

  const connected = () => {
    if (!api) throw new Error("The daemon is still starting");
    return api;
  };
  const withdraw = provideForSwitch({
    adoptAccounts: (from) => adoptFrom(store, from, env),
    async openAdopted() {
      const rules = await store.settingsToOpen();
      if (rules) await writeSwitching(rules);
      await store.open();
      await runtime.rejoin(connected());
      await followGoogle(true);
    },
    resumeTurns: (turns) => runtime.resumeTurns(connected(), turns),
    turnsWaiting: () => runtime.turnsWaiting(),
    async giveBackAccounts() {
      await runtime.dropTurns();
      const held: string[] = [];
      let cause: unknown;
      for (const account of await listFromA1pa(store)) {
        try {
          await remove(connected(), account, true);
        } catch (error) {
          log("an account was not given back to a1pa", error);
          held.push(account.name ?? account.id);
          cause ??= error;
        }
      }
      if (held.length > 0) throw new AccountsNotReturnedError(held, cause);
    },
  });

  return () => {
    withdraw();
    forgetStart();
    void runtime.dispose();
    logins.dispose();
  };
}
