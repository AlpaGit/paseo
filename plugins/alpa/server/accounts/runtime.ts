import type {
  PluginHookContext,
  PluginHookPayload,
  PluginHookResult,
} from "@getpaseo/plugin/server";
import {
  ACCOUNT_KEY,
  AGENT_KEY,
  SWITCH_ROW,
  type AccountView,
  type RowAccount,
  type SwitchingSettings,
  type SwitchRow,
  type UsageWindow,
} from "../../shared/accounts/contracts.js";
import { accountKind, FRESH_PROVIDER_PREFIX, KIND_PROVIDER } from "../../shared/accounts/names.js";
import { CODEX_SETUP } from "./codex-home.js";
import { GEMINI_SETUP, geminiHome } from "./gemini-home.js";
import { isForeignSessionMessage, isLimitMessage, limitScope, parseReset } from "./limits.js";
import { accountEnv, codexHome, providerEnv } from "./logins.js";
import {
  EARLY_INTERVAL_MS,
  fullUntil,
  pickAfterLimit,
  pickBeforeLimit,
  standing,
  windowThreshold,
  type Candidate,
} from "./policy.js";
import {
  isDefaultAccount,
  type Account,
  type AccountStore,
  type Reading,
  type Wait,
} from "./store.js";
import { prepareHome } from "./shared-home.js";
import { pluginMessageId } from "../message-origin.js";
import { NEVER_READ, type UsageReader } from "./usage.js";

type Paseo = PluginHookContext["paseo"];
type AgentHandle = ReturnType<Paseo["agents"]["ref"]>;
type OpenRequest = PluginHookPayload<"agent.open.before">["request"];
type CreateRequest = PluginHookPayload<"agent.create.before">["request"];
type HookAgent = PluginHookPayload<"agent.turn.after">["agent"];
type Applied = "now" | "after_turn" | "next_open";

const PARENT_LABEL = "paseo.parent-agent-id";
/** How long a decision waits for usage; a chat is stopped meanwhile. */
const DECISION_WAIT_MS = 10_000;
const LIST_WAIT_MS = 3_000;
/** Reading a Google account starts its CLI: about as often as a1pa does for an idle account. */
const USAGE_AGE_MS = 10 * 60_000;
/** After a refusal the numbers have just changed. */
const LIMIT_AGE_MS = 60_000;
/** A limit this short is waited out rather than worth another account. */
const SHORT_LIMIT_MS = 3 * 60_000;
const IDLE_WAIT_MS = 15_000;
/** A limit that says nothing of its reset is tried again after this. */
const UNKNOWN_RESET_MS = 60 * 60_000;
/** Providers reset on the minute, give or take. */
const RESET_MARGIN_MS = 60_000;
const MAX_WAITS = 3;
/** A message Paseo did not take, or a chat that was busy, is tried again after this. */
const RETRY_MS = 60_000;
/** A wait that has ended, kept with its count until a turn answers. Never due by itself. */
const RESUMED = Number.MAX_SAFE_INTEGER;
/** A timer set for hours misses a night's sleep: the clock is looked at this often while waiting. */
const CLOCK_CHECK_MS = 10 * 60_000;

// Shown in the chat as they are sent, like Paseo's own "Resume working." after a restart.
const CONTINUE_PROMPT = "Usage limit passed: now on another account. Resume working.";
const RESET_PROMPT = "Usage limit reset. Resume working.";
const NEW_SESSION_PROMPT =
  "Now on another account, in a new session with this chat's history attached. Resume working.";

export interface RuntimeDeps {
  store: AccountStore;
  usage: UsageReader;
  settings(): Promise<SwitchingSettings>;
  env: NodeJS.ProcessEnv;
  now(): number;
  log(message: string, error: unknown): void;
}

interface ViewRequest {
  agentId?: string;
  model?: string | null;
  kind?: Account["kind"];
  asked?: boolean;
}

interface Move {
  reason: SwitchRow["reason"];
  window?: UsageWindow | null;
  threshold?: number | null;
}

function isUsable(account: Account, reading: Reading | null): boolean {
  if (!reading || reading.state === "signed_out" || reading.state === "unknown") return false;
  // agy fails the same way signed out and out of reach: one that never answered is not a refuge.
  return !(account.kind === "google" && reading.state === "error" && reading.readAt === null);
}

/** Opening the chat again would end a turn, or what the agent left running after one. */
function isAtWork(handle: AgentHandle): boolean {
  const agent = handle.current();
  return agent?.status === "running" || (agent?.backgroundWork?.count ?? 0) > 0;
}

/** Which account each chat runs on, and moving a chat between accounts without losing its session. */
export class AccountsRuntime {
  /** The account each live process was opened on. */
  private readonly opened = new Map<string, string>();
  /** Chats this plugin is about to prompt: that turn is not the user's. */
  private readonly resuming = new Set<string>();
  /** Accounts the interrupted turn hit a limit on. Never tried again for it, so moves always end. */
  private readonly tried = new Map<string, Set<string>>();
  private readonly turnsStarted = new Map<string, number>();
  private readonly movedAt = new Map<string, number>();
  private readonly moving = new Map<string, Promise<unknown>>();
  /** Why a chat that was running moves once its turn ends. */
  private readonly pending = new Map<string, Move>();
  /** Accounts being removed: no chat opens on one any more. */
  private readonly leaving = new Set<string>();
  /** Chats whose wait is being acted on: the timer leaves them alone. */
  private readonly busy = new Map<string, Promise<void>>();
  private paseo: Paseo | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: RuntimeDeps) {}

  /** With the daemon's start, or the first hook or handler. Picks up the saved waits. */
  attach(paseo: Paseo): void {
    if (this.paseo) return;
    this.paseo = paseo;
    void this.schedule();
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
  }

  async beforeCreate(request: CreateRequest): Promise<PluginHookResult<"agent.create.before">> {
    const kind = accountKind(request.config.provider);
    if (!kind || request.metadata?.[ACCOUNT_KEY] !== undefined) return;
    const settings = await this.deps.settings();
    if (!settings.auto) return;
    const model = request.config.model ?? null;
    const own = await this.deps.store.fallback(kind, this.leaving);
    const { current, candidates } = await this.candidates(kind, own?.id, model, null);
    if (!current) return;
    const input = {
      candidates,
      current,
      model,
      settings,
      now: this.deps.now(),
    };
    const limited = (current.limitedUntil ?? 0) > input.now;
    const pick = limited ? pickAfterLimit(input) : pickBeforeLimit(input);
    if (!pick) return;
    return { ...request, metadata: { ...request.metadata, [ACCOUNT_KEY]: pick.id } };
  }

  async beforeOpen(
    request: OpenRequest,
    paseo: Paseo,
  ): Promise<PluginHookResult<"agent.open.before">> {
    const kind = accountKind(request.provider);
    if (!kind) return;
    const { store, env, log } = this.deps;
    const account = await this.accountToOpen(request, paseo);
    if (!account) return;
    // Written down as soon as it is not the CLI's own login: a chat never changes account by itself.
    const unsaid = await this.isUnsaid(request.metadata[ACCOUNT_KEY], account);
    const patch = {
      ...(request.metadata[AGENT_KEY] === request.agentId ? {} : { [AGENT_KEY]: request.agentId }),
      ...(unsaid ? { [ACCOUNT_KEY]: account.id } : {}),
    };
    if (Object.keys(patch).length > 0) {
      // Never awaited: the write waits for this open to finish.
      void paseo.agents
        .ref(request.agentId)
        .setMetadata(patch)
        .catch((error: unknown) => log("could not note the account on the agent", error));
    }
    if (request.purpose === "interactive") this.opened.set(request.agentId, account.id);
    const folder = store.folder(account.id);
    const own = isDefaultAccount(account);
    let launch = accountEnv(account, folder);
    // A chat on the provider made for another account, see `openNewSession`.
    if (own && kind === "codex" && request.provider !== KIND_PROVIDER.codex)
      launch = { CODEX_HOME: await this.userCodexHome(paseo) };
    if (!own && kind === "codex")
      await prepareHome(CODEX_SETUP, await this.userCodexHome(paseo), folder);
    if (!own && kind === "google") await prepareHome(GEMINI_SETUP, geminiHome(env), folder);
    if (Object.keys(launch).length === 0) return;
    return { ...request, env: { ...request.env, ...launch } };
  }

  /** Also when the chat names an account that was removed while it was closed. */
  private async isUnsaid(named: unknown, account: Account): Promise<boolean> {
    if (named === undefined) return !isDefaultAccount(account);
    return typeof named === "string" && (await this.deps.store.find(named)) === null;
  }

  private async accountToOpen(request: OpenRequest, paseo: Paseo): Promise<Account | null> {
    const inherited =
      request.reason === "create" && request.metadata[ACCOUNT_KEY] === undefined
        ? await this.parentAccount(request, paseo)
        : null;
    const account = inherited ?? (await this.accountOf(request));
    // Removed while it was looked up, see `remove`.
    return account && this.leaving.has(account.id) ? this.accountOf(request) : account;
  }

  turnStarted(agentId: string): void {
    this.turnsStarted.set(agentId, this.deps.now());
    if (this.resuming.delete(agentId)) return;
    this.tried.delete(agentId);
    void this.deps.store.setWait(agentId, null);
  }

  closed(agentId: string): void {
    this.opened.delete(agentId);
  }

  archived(agentId: string): void {
    for (const state of [this.opened, this.tried, this.turnsStarted, this.movedAt, this.pending])
      state.delete(agentId);
    this.resuming.delete(agentId);
    void this.deps.store.setWait(agentId, null);
  }

  async turnEnded(
    { agent, outcome }: PluginHookPayload<"agent.turn.after">,
    paseo: Paseo,
  ): Promise<void> {
    if (!accountKind(agent.provider)) return;
    // A chat taken off a removed account opens again elsewhere, see `remove`.
    if (this.leaving.has(this.opened.get(agent.id) ?? "")) return;
    const endedAt = this.deps.now();
    const chosen = await this.accountOf(agent);
    const running = (await this.deps.store.find(this.opened.get(agent.id))) ?? chosen;
    if (!chosen || !running) return;
    const handle = paseo.agents.ref(agent.id);

    const limited = outcome.kind === "failed" && (await this.isLimit(running, outcome.error));
    if (chosen.id !== running.id) {
      if (limited) await this.noteLimit(running, outcome.error.message, handle);
      const move = this.pending.get(agent.id) ?? { reason: "manual" };
      const applied = await this.reopen(handle, running, chosen, move);
      if (limited && applied !== "after_turn")
        await this.resume(handle, chosen, CONTINUE_PROMPT, endedAt);
      return;
    }
    if (limited) return this.afterLimit(agent, handle, running, outcome.error.message, endedAt);
    if (outcome.kind === "failed" && isForeignSessionMessage(outcome.error.message))
      return this.openNewSession(handle, running, paseo);
    if (outcome.kind !== "completed") return;
    this.tried.delete(agent.id);
    await this.deps.store.setWait(agent.id, null);
    await handle.refresh();
    await this.deps.store.clearLimits(running.id, handle.current()?.model ?? null);
    await this.beforeLimit(agent, handle, running);
  }

  /** The user's choice. The session, its settings and its history stay; only the login changes. */
  async switchTo(paseo: Paseo, agentId: string, accountId: string): Promise<Applied> {
    const handle = paseo.agents.ref(agentId);
    await handle.refresh();
    const agent = handle.current();
    const target = await this.deps.store.find(accountId);
    if (
      !agent ||
      !target ||
      this.leaving.has(target.id) ||
      accountKind(agent.provider) !== target.kind
    )
      throw new Error("This account cannot run this chat");
    const chosen = await this.accountOf(agent);
    // By id: the process may still hold an account that is gone.
    const openedOn = this.opened.get(agentId);
    const running = (await this.deps.store.find(openedOn)) ?? chosen ?? target;
    await handle.setMetadata({ [ACCOUNT_KEY]: target.id });
    if ((openedOn ?? running.id) === target.id) return "now";
    try {
      const applied = await this.reopen(handle, running, target, { reason: "manual" });
      await this.waitOn(handle, target);
      return applied;
    } catch (error) {
      await handle.setMetadata({ [ACCOUNT_KEY]: chosen?.id ?? null });
      throw error;
    }
  }

  async views({ agentId, model = null, kind, asked = false }: ViewRequest = {}): Promise<{
    accounts: AccountView[];
    running: string | null;
    refreshing: boolean;
  }> {
    const { store, usage } = this.deps;
    const accounts = await store.accounts(kind);
    // Google wants its usage read when the user asks, not each time a chat shows.
    const read = accounts.filter((account) => asked || account.kind !== "google");
    const { readings, late } = await usage.readAll(read, {
      maxWaitMs: LIST_WAIT_MS,
      maxAgeMs: USAGE_AGE_MS,
    });
    for (const { id } of accounts)
      if (!readings.has(id)) readings.set(id, (await store.reading(id)) ?? NEVER_READ);
    const now = this.deps.now();
    const views = await Promise.all(
      accounts.map(async (account): Promise<AccountView> => {
        const reading = readings.get(account.id)!;
        const until = await store.limitedUntil(account.id, model);
        const twin = accounts.find(
          (other) =>
            other.id !== account.id &&
            other.kind === account.kind &&
            reading.key !== null &&
            readings.get(other.id)?.key === reading.key,
        );
        return {
          id: account.id,
          kind: account.kind,
          name: account.name,
          manualOnly: account.manualOnly,
          isDefault: isDefaultAccount(account),
          email: reading.email,
          plan: reading.plan,
          state: reading.state,
          windows: reading.windows,
          readAt: reading.readAt,
          limitedUntil: until !== null && until > now ? until : null,
          sameAs: twin?.id ?? null,
        };
      }),
    );
    return {
      accounts: views,
      running: (agentId && this.opened.get(agentId)) || null,
      refreshing: late || accounts.some((account) => usage.isReading(account.id)),
    };
  }

  /**
   * Removes an account once no process runs on it any more: `erase` then forgets it and deletes its
   * login. A chat that cannot leave stops the removal, and the account stays. So do chats at work,
   * whose number it returns, unless the user accepts to cut them.
   */
  async remove(
    paseo: Paseo,
    account: Account,
    { cutTurns, erase }: { cutTurns: boolean; erase: () => Promise<void> },
  ): Promise<number> {
    this.leaving.add(account.id);
    try {
      const working = cutTurns ? 0 : await this.countWorking(paseo, account);
      if (working > 0) return working;
      const onAccount = () => [...this.opened].find(([, id]) => id === account.id)?.[0];
      for (let agentId = onAccount(); agentId; agentId = onAccount())
        await this.takeOff(paseo.agents.ref(agentId), account, cutTurns);
      await this.forget(paseo, account);
      await erase();
      return 0;
    } finally {
      this.leaving.delete(account.id);
    }
  }

  private async countWorking(paseo: Paseo, account: Account): Promise<number> {
    const chats = [...this.opened].filter(([, id]) => id === account.id);
    const working = await Promise.all(
      chats.map(async ([agentId]) => {
        const handle = paseo.agents.ref(agentId);
        await handle.refresh();
        return isAtWork(handle);
      }),
    );
    return working.filter(Boolean).length;
  }

  private async takeOff(handle: AgentHandle, account: Account, cutTurns: boolean): Promise<void> {
    await this.moving.get(handle.id)?.catch(() => undefined);
    await handle.refresh();
    const agent = handle.current();
    const to = agent && agent.status !== "closed" ? await this.accountOf(agent) : null;
    if (!to) {
      this.opened.delete(handle.id);
      return;
    }
    const cut = isAtWork(handle);
    if (cut && !cutTurns) throw new Error("A chat has just started to work on this account");
    this.pending.delete(handle.id);
    await handle.setMetadata({ [ACCOUNT_KEY]: to.id });
    try {
      await handle.reload();
      if (this.opened.get(handle.id) === account.id) throw new Error("The chat did not reopen");
    } catch (error) {
      await handle.refresh();
      // Closed on the way: nothing holds the login, and the chat opens on `to` when next needed.
      if (handle.status !== "closed") {
        await handle.setMetadata({ [ACCOUNT_KEY]: account.id });
        throw error;
      }
      this.opened.delete(handle.id);
    }
    await this.note(handle, account, to, {
      event: "moved",
      reason: cut ? "removed_at_work" : "removed",
    });
  }

  /** A removed account's Codex provider may still own chats: it goes back to the CLI's own login. */
  private async forget(paseo: Paseo, account: Account): Promise<void> {
    const provider = FRESH_PROVIDER_PREFIX + account.id;
    const { config } = await paseo.config.get();
    if (!config.providers[provider]) return;
    await paseo.config.patch({
      providers: {
        [provider]: { label: "Codex", env: { CODEX_HOME: await this.userCodexHome(paseo) } },
      },
    });
  }

  private async userCodexHome(paseo: Paseo): Promise<string> {
    const { config } = await paseo.config.get();
    return codexHome(providerEnv("codex", config.providers, this.deps.env));
  }

  private async accountOf(agent: {
    provider: string;
    metadata?: Readonly<Record<string, unknown>> | null;
  }): Promise<Account | null> {
    const kind = accountKind(agent.provider);
    if (!kind) return null;
    const chosen = agent.metadata?.[ACCOUNT_KEY];
    const account = typeof chosen === "string" ? await this.deps.store.find(chosen) : null;
    // A removed account leaves its chats on the CLI's own login.
    return account?.kind === kind && !this.leaving.has(account.id)
      ? account
      : this.deps.store.fallback(kind, this.leaving);
  }

  private async parentAccount(request: OpenRequest, paseo: Paseo): Promise<Account | null> {
    const parentId = request.labels[PARENT_LABEL]?.trim();
    if (!parentId) return null;
    const parent = paseo.agents.ref(parentId);
    await parent.refresh().catch(() => null);
    const agent = parent.current();
    if (!agent || accountKind(agent.provider) !== accountKind(request.provider)) return null;
    const account = await this.accountOf(agent);
    return account && !isDefaultAccount(account) ? account : null;
  }

  private async candidates(
    kind: Account["kind"],
    currentId: string | undefined,
    model: string | null,
    maxWaitMs: number | null,
  ): Promise<{ current: Candidate | undefined; candidates: Candidate[] }> {
    const { store, usage } = this.deps;
    const accounts = (await store.accounts(kind)).filter(({ id }) => !this.leaving.has(id));
    const fresh =
      maxWaitMs === null
        ? null
        : (await usage.readAll(accounts, { maxWaitMs, maxAgeMs: USAGE_AGE_MS })).readings;
    const candidates = await Promise.all(
      accounts.map(async (account): Promise<Candidate> => {
        const reading: Reading | null = fresh?.get(account.id) ?? (await store.reading(account.id));
        return {
          id: account.id,
          key: reading?.key ?? null,
          signedIn: isUsable(account, reading),
          manualOnly: account.manualOnly,
          limitedUntil: await store.limitedUntil(account.id, model),
          windows: reading && reading.windows.length > 0 ? reading.windows : null,
          readAt: reading?.readAt ?? null,
        };
      }),
    );
    return { current: candidates.find((candidate) => candidate.id === currentId), candidates };
  }

  private async readNow(account: Account, maxAgeMs: number): Promise<Reading> {
    return (await this.deps.usage.read(account, { maxWaitMs: DECISION_WAIT_MS, maxAgeMs })).reading;
  }

  private async isLimit(
    account: Account,
    error: { message: string; code?: string },
  ): Promise<boolean> {
    if (isLimitMessage(account.kind, error.message) || error.code === "usageLimitExceeded")
      return true;
    // `rate_limit` is also said of throttling: the account's own numbers settle it.
    if (error.code !== "rate_limit") return false;
    const { windows } = await this.readNow(account, LIMIT_AGE_MS);
    return fullUntil(windows, null, this.deps.now()) !== null;
  }

  private async noteLimit(account: Account, message: string, handle: AgentHandle): Promise<number> {
    const now = this.deps.now();
    const model = handle.current()?.model ?? null;
    const { windows } = await this.readNow(account, LIMIT_AGE_MS);
    const until =
      fullUntil(windows, model, now) ?? parseReset(message, now) ?? now + UNKNOWN_RESET_MS;
    await this.deps.store.setLimit(account.id, limitScope(account.kind, model, message), until);
    return until;
  }

  private async afterLimit(
    agent: HookAgent,
    handle: AgentHandle,
    account: Account,
    message: string,
    failedAt: number,
  ): Promise<void> {
    await handle.refresh();
    const model = handle.current()?.model ?? null;
    const until = await this.noteLimit(account, message, handle);
    const settings = await this.deps.settings();
    if (!settings.auto) {
      await this.note(handle, account, null, { event: "blocked", reason: "limit", until });
      return;
    }
    const tried = this.tried.get(agent.id) ?? new Set<string>();
    this.tried.set(agent.id, tried.add(account.id));
    const { current, candidates } = await this.candidates(
      account.kind,
      account.id,
      model,
      DECISION_WAIT_MS,
    );
    if (!current) return;
    const now = this.deps.now();
    const short = until - now <= SHORT_LIMIT_MS;
    const pick = short
      ? null
      : pickAfterLimit({ candidates, current, model, settings, now, tried });
    const target = await this.deps.store.find(pick?.id);
    if (!target) return this.wait(agent.id, handle, account, candidates, until);
    const { window } = standing(current.windows, model, settings, now);
    await this.act(agent.id, () =>
      this.moveAndResume(handle, account, target, { reason: "limit", window }, failedAt),
    );
  }

  private async moveAndResume(
    handle: AgentHandle,
    from: Account,
    to: Account,
    move: Move,
    since: number,
  ): Promise<void> {
    const { store, now } = this.deps;
    const text = move.reason === "reset" ? RESET_PROMPT : CONTINUE_PROMPT;
    const attempts = (await store.waits())[handle.id]?.attempts ?? 0;
    // Written before the move: a stop between the two still resumes the turn.
    await store.setWait(handle.id, {
      until: now(),
      accountId: to.id,
      attempts,
      text,
      messageId: null,
    });
    await handle.setMetadata({ [ACCOUNT_KEY]: to.id });
    let applied: Applied;
    try {
      applied = await this.reopen(handle, from, to, move);
    } catch (error) {
      await handle.setMetadata({ [ACCOUNT_KEY]: from.id });
      throw error;
    }
    if (applied === "after_turn" && !this.wroteSince(handle.id, since))
      return this.postpone(handle.id);
    await this.resume(handle, to, text, since);
  }

  /** Early, between turns: the chat has nothing to resume. */
  private async beforeLimit(
    agent: HookAgent,
    handle: AgentHandle,
    account: Account,
  ): Promise<void> {
    const settings = await this.deps.settings();
    if (!settings.auto) return;
    const now = this.deps.now();
    if (now - (this.movedAt.get(agent.id) ?? 0) < EARLY_INTERVAL_MS) return;
    const { windows } = await this.readNow(account, USAGE_AGE_MS);
    const live = handle.current();
    const model = live?.model ?? null;
    const tightest = standing(windows, model, settings, now);
    // Reopening ends what the agent left running after its turn: a choice for the user only.
    if (!tightest.overThreshold || (live?.backgroundWork?.count ?? 0) > 0) return;
    const { current, candidates } = await this.candidates(
      account.kind,
      account.id,
      model,
      DECISION_WAIT_MS,
    );
    if (!current) return;
    const pick = pickBeforeLimit({ candidates, current, model, settings, now });
    const target = await this.deps.store.find(pick?.id);
    if (!target || !tightest.window) return;
    await handle.setMetadata({ [ACCOUNT_KEY]: target.id });
    try {
      await this.reopen(handle, account, target, {
        reason: "threshold",
        window: tightest.window,
        threshold: windowThreshold(tightest.window, settings),
      });
    } catch (error) {
      await handle.setMetadata({ [ACCOUNT_KEY]: account.id });
      throw error;
    }
  }

  /**
   * Opens the chat's session again on `to`, already chosen in its metadata. A running chat keeps
   * its process until the turn ends, and one with no process opens there when next needed.
   */
  private async reopen(
    handle: AgentHandle,
    from: Account,
    to: Account,
    move: Move,
  ): Promise<Applied> {
    const before = this.moving.get(handle.id);
    const run = (async (): Promise<Applied> => {
      await before?.catch(() => undefined);
      await handle.refresh();
      if (move.reason !== "manual" && handle.status === "running")
        await handle.waitForFinish(IDLE_WAIT_MS);
      if (handle.status === "running" || handle.status === "initializing") {
        this.pending.set(handle.id, move);
        return "after_turn";
      }
      this.pending.delete(handle.id);
      const live = this.opened.has(handle.id) && handle.status !== "closed";
      if (live) await handle.reload();
      this.movedAt.set(handle.id, this.deps.now());
      await this.note(handle, from, to, { event: "moved", ...move });
      return live ? "now" : "next_open";
    })();
    this.moving.set(handle.id, run);
    try {
      return await run;
    } finally {
      if (this.moving.get(handle.id) === run) this.moving.delete(handle.id);
    }
  }

  private wroteSince(agentId: string, since: number): boolean {
    return (this.turnsStarted.get(agentId) ?? 0) > since;
  }

  /**
   * Once per interruption, and only when nobody wrote to the chat meanwhile. The wait stays on disk
   * until Paseo's queue has the message, and a second try sends the same id, which it takes once.
   */
  private async resume(
    handle: AgentHandle,
    account: Account,
    text: string,
    since: number,
  ): Promise<void> {
    const { store, now, log } = this.deps;
    if (this.wroteSince(handle.id, since)) return store.setWait(handle.id, null);
    const saved = (await store.waits())[handle.id];
    const messageId = saved?.messageId ?? pluginMessageId("accounts");
    const wait: Wait = {
      until: now(),
      accountId: account.id,
      attempts: saved?.attempts ?? 0,
      text: saved?.messageId ? saved.text : text,
      messageId,
    };
    await store.setWait(handle.id, wait);
    this.resuming.add(handle.id);
    try {
      await handle.send(wait.text, { messageId, activeTurnBehavior: "queue" });
    } catch (error) {
      this.resuming.delete(handle.id);
      log("a chat could not be resumed yet", error);
      return this.postpone(handle.id);
    }
    // Its turn may be over already, and the wait with it.
    if ((await store.waits())[handle.id]?.messageId === messageId)
      await store.setWait(handle.id, { ...wait, until: RESUMED, messageId: null });
  }

  /** The user moved a chat that waits: it goes on there as soon as that account can. */
  private async waitOn(handle: AgentHandle, account: Account): Promise<void> {
    const { store, now } = this.deps;
    const wait = (await store.waits())[handle.id];
    if (!wait) return;
    if (wait.until === RESUMED) return store.setWait(handle.id, null);
    const limited = await store.limitedUntil(account.id, handle.current()?.model ?? null);
    const until = limited !== null && limited > now() ? limited + RESET_MARGIN_MS : now();
    const text = wait.messageId ? wait.text : CONTINUE_PROMPT;
    await store.setWait(handle.id, { ...wait, until, accountId: account.id, text });
    await this.schedule();
  }

  private async postpone(agentId: string): Promise<void> {
    const { store, now } = this.deps;
    const wait = (await store.waits())[agentId];
    if (!wait || wait.until === RESUMED) return;
    await store.setWait(agentId, { ...wait, until: Math.max(wait.until, now() + RETRY_MS) });
  }

  /** Acts on a chat's wait, one at a time. What fails is tried again later: the wait is still there. */
  private async act(agentId: string, run: () => Promise<void>): Promise<void> {
    const before = this.busy.get(agentId);
    const action = (async () => {
      await before?.catch(() => undefined);
      try {
        await run();
      } catch (error) {
        await this.postpone(agentId);
        throw error;
      }
    })();
    this.busy.set(agentId, action);
    try {
      await action;
    } finally {
      if (this.busy.get(agentId) === action) this.busy.delete(agentId);
      await this.schedule();
    }
  }

  /** The other account cannot read the session: a new one starts there, given the chat's history. */
  private async openNewSession(handle: AgentHandle, account: Account, paseo: Paseo): Promise<void> {
    if (account.kind !== "codex") {
      // Paseo opens a new session on another provider only, and this kind has one.
      if (this.movedAt.has(handle.id))
        await this.note(handle, account, null, { event: "session_refused", reason: "manual" });
      return;
    }
    await handle.refresh();
    const agent = handle.current();
    const provider = isDefaultAccount(account) ? "codex" : FRESH_PROVIDER_PREFIX + account.id;
    if (!agent || agent.provider === provider) return;
    if (!isDefaultAccount(account)) {
      const folder = this.deps.store.folder(account.id);
      await paseo.config.patch({
        providers: {
          [provider]: {
            extends: "codex",
            label: `Codex (${account.name ?? account.id})`,
            env: { CODEX_HOME: folder },
          },
        },
      });
    }
    this.resuming.add(handle.id);
    try {
      await handle.switchProvider({
        provider,
        model: agent.model,
        modeId: agent.currentModeId,
        thinkingOptionId: agent.thinkingOptionId,
        text: NEW_SESSION_PROMPT,
        messageId: pluginMessageId("accounts"),
      });
    } catch (error) {
      this.resuming.delete(handle.id);
      throw error;
    }
    await this.note(handle, account, account, { event: "new_session", reason: "manual" });
  }

  private async wait(
    agentId: string,
    handle: AgentHandle,
    account: Account,
    candidates: readonly Candidate[],
    until: number,
  ): Promise<void> {
    const attempts = ((await this.deps.store.waits())[agentId]?.attempts ?? 0) + 1;
    if (attempts > MAX_WAITS) {
      await this.deps.store.setWait(agentId, null);
      await this.note(handle, account, null, { event: "blocked", reason: "limit", until });
      return;
    }
    const now = this.deps.now();
    const resets = candidates
      .filter((candidate) => candidate.signedIn && !candidate.manualOnly)
      .flatMap((candidate) =>
        candidate.limitedUntil !== null && candidate.limitedUntil > now
          ? [candidate.limitedUntil]
          : [],
      );
    const first = Math.min(until, ...resets) + RESET_MARGIN_MS;
    await this.deps.store.setWait(agentId, {
      until: first,
      accountId: account.id,
      attempts,
      text: RESET_PROMPT,
      messageId: null,
    });
    await this.note(handle, account, null, { event: "waiting", reason: "limit", until: first });
    await this.schedule();
  }

  /** One timer for all waits, none when nothing waits. */
  private async schedule(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const due = Object.entries(await this.deps.store.waits())
      .filter(([agentId, wait]) => wait.until !== RESUMED && !this.busy.has(agentId))
      .map(([, wait]) => wait.until);
    if (due.length === 0) return;
    const delay = Math.min(Math.max(Math.min(...due) - this.deps.now(), 0), CLOCK_CHECK_MS);
    if (this.timer) return;
    this.timer = setTimeout(() => void this.wakeDue(), delay);
    this.timer.unref();
  }

  private async wakeDue(): Promise<void> {
    const now = this.deps.now();
    const waits = Object.entries(await this.deps.store.waits());
    await Promise.all(
      waits
        .filter(([agentId, wait]) => wait.until <= now && !this.busy.has(agentId))
        .map(([agentId]) =>
          this.act(agentId, () => this.wake(agentId)).catch((error: unknown) =>
            this.deps.log("could not resume a chat after a reset", error),
          ),
        ),
    );
    await this.schedule();
  }

  private async wake(agentId: string): Promise<void> {
    const { store } = this.deps;
    this.tried.delete(agentId);
    const handle = this.paseo!.agents.ref(agentId);
    await handle.refresh();
    const agent = handle.current();
    const account = agent && !agent.archivedAt ? await this.accountOf(agent) : null;
    if (!agent || !account) return store.setWait(agentId, null);
    // A turn the user started takes the wait back by itself.
    if (agent.status === "running" || agent.status === "initializing")
      return this.postpone(agentId);
    const wait = (await store.waits())[agentId];
    if (!wait || wait.until === RESUMED) return;
    const now = this.deps.now();
    if (wait.messageId) return this.resume(handle, account, wait.text, now);
    const { current, candidates } = await this.candidates(
      account.kind,
      account.id,
      agent.model,
      DECISION_WAIT_MS,
    );
    const settings = await this.deps.settings();
    const pick =
      current && (current.limitedUntil ?? 0) > now
        ? pickAfterLimit({ candidates, current, model: agent.model, settings, now })
        : null;
    const target = await store.find(pick?.id);
    if (target) return this.moveAndResume(handle, account, target, { reason: "reset" }, now);
    await this.resume(handle, account, wait.text || RESET_PROMPT, now);
  }

  private async describe(account: Account): Promise<RowAccount> {
    const reading = await this.deps.store.reading(account.id);
    return { kind: account.kind, name: account.name, email: reading?.email ?? null };
  }

  private async note(
    handle: AgentHandle,
    from: Account,
    to: Account | null,
    row: Pick<SwitchRow, "event" | "reason"> & Partial<SwitchRow>,
  ): Promise<void> {
    const data: SwitchRow = {
      window: null,
      threshold: null,
      until: null,
      ...row,
      from: await this.describe(from),
      to: to ? await this.describe(to) : null,
    };
    await handle.timeline
      .append({ type: "plugin", id: `account-${crypto.randomUUID()}`, ...SWITCH_ROW, data })
      .catch((error: unknown) => this.deps.log("could not add a line to the chat", error));
  }
}
