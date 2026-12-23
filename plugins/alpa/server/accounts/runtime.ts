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
  type FailureCause,
  type RowAccount,
  type SwitchingSettings,
  type SwitchRow,
  type UsageWindow,
} from "../../shared/accounts/contracts.js";
import { accountKind, FRESH_PROVIDER_PREFIX, KIND_PROVIDER } from "../../shared/accounts/names.js";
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
  type PickInput,
} from "./policy.js";
import {
  isDefaultAccount,
  isOpen,
  type Account,
  type AccountStore,
  type Reading,
  type Wait,
} from "./store.js";
import { handedMessageId, isWrittenByUser, pluginMessageId } from "../message-origin.js";
import { AfterFailure } from "./after-failure.js";
import { joinGoogleLogin, prepareAccount } from "./homes.js";
import { tellTurnTaken, type TurnToResume } from "./for-switch.js";
import { MAX_TRIES, passingCause, retryDelay } from "./failures.js";
import { Waits } from "./waits.js";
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
/** A turn that ran this long got somewhere: past what a CLI spends on its own tries. */
const PROGRESS_MS = 10 * 60_000;
/** A failure that says "in 20 seconds" is believed up to this. */
const SAID_DELAY_MS = 60 * 60_000;

// Shown in the chat as they are sent, like Paseo's own "Resume working." after a restart.
const CONTINUE_PROMPT = "Usage limit passed: now on another account. Resume working.";
const RESET_PROMPT = "Usage limit reset. Resume working.";
const FAILURE_PROMPT =
  "A passing failure cut the turn. Resume working, and check whether an action already took effect before repeating it.";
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

interface Failure {
  message: string;
  limited: boolean;
  cause: FailureCause | null;
}

interface Move {
  reason: SwitchRow["reason"];
  window?: UsageWindow | null;
  threshold?: number | null;
}

const NO_DETAIL = {
  window: null,
  threshold: null,
  until: null,
  wait: null,
  cause: null,
  tries: null,
} as const;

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
  private paseo: Paseo | null = null;
  private readonly waits: Waits;
  private readonly afterFailures: AfterFailure;

  constructor(private readonly deps: RuntimeDeps) {
    const { store, now, log } = deps;
    const wake = (agentId: string) => this.wake(agentId);
    this.waits = new Waits({ store, now, log, wake, taken: tellTurnTaken });
    this.afterFailures = new AfterFailure({
      resume: async (agentId) => {
        const wait = await this.waits.get(agentId);
        if (!wait) return "none";
        return wait.pending ? "to come" : "sent";
      },
    });
    store.onWaitChange = (agentId) => this.afterFailures.changed(agentId);
    this.afterFailures.expose();
  }

  /** With the daemon's start, or the first hook or handler. Picks up the saved waits. */
  attach(paseo: Paseo): void {
    if (this.paseo) return;
    this.paseo = paseo;
    this.waits.attach(paseo);
  }

  dispose(): Promise<void> {
    this.afterFailures.dispose();
    return this.waits.dispose();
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
    // Written down at once: the account of new chats may change, and theirs never by itself.
    const unsaid = await this.isUnsaid(request.metadata[ACCOUNT_KEY]);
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
    const usersCodex = () => this.userCodexHome(paseo);
    if (!own) await prepareAccount(store, account, { env, codexHome: usersCodex });
    if (Object.keys(launch).length === 0) return;
    return { ...request, env: { ...request.env, ...launch } };
  }

  /** Also when the chat names an account that was removed while it was closed. */
  private async isUnsaid(named: unknown): Promise<boolean> {
    if (typeof named !== "string") return true;
    return (await this.deps.store.find(named)) === null;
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
    this.afterFailures.turnStarted(agentId);
    if (this.resuming.delete(agentId)) return;
    this.tried.delete(agentId);
    void this.waits.end(agentId, "over");
  }

  closed(agentId: string): void {
    this.shareLogin(agentId);
    this.opened.delete(agentId);
  }

  archived(agentId: string): void {
    for (const state of [this.opened, this.tried, this.turnsStarted, this.movedAt, this.pending])
      state.delete(agentId);
    this.resuming.delete(agentId);
    this.afterFailures.forget(agentId);
    void this.deps.store.setWait(agentId, null);
  }

  turnEnded(event: PluginHookPayload<"agent.turn.after">, paseo: Paseo): Promise<void> {
    const handled = this.followUp(event, paseo);
    this.afterFailures.turnEnded(event.agent.id, event.turnId, handled);
    this.shareLogin(event.agent.id);
    return handled;
  }

  /**
   * agy may have written its login anew: a1pa has it at once, not at the next launch, since it can
   * take its work back while this daemon is stopped.
   */
  private shareLogin(agentId: string): void {
    const { store, log } = this.deps;
    const share = async () => {
      const account = await store.find(this.opened.get(agentId));
      if (!account?.adopted || !isOpen(account) || store.uses.isClosed(account.id)) return;
      await store.uses.during(account.id, () => joinGoogleLogin(store, account));
    };
    share().catch((error: unknown) => log("could not share a login with a1pa", error));
  }

  private async followUp(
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
    const failure =
      outcome.kind === "failed" ? await this.readFailure(running, outcome.error) : null;

    if (chosen.id !== running.id)
      return this.afterMovedTurn(handle, { from: running, to: chosen }, failure, endedAt);
    if (failure) return this.afterFailedTurn(agent, handle, running, failure, endedAt, paseo);
    // Answered, or stopped by the user: nothing is left to resume.
    await this.waits.end(agent.id, "over");
    if (outcome.kind !== "completed") return;
    this.tried.delete(agent.id);
    await handle.refresh();
    await this.deps.store.clearLimits(running.id, handle.current()?.model ?? null);
    await this.beforeLimit(agent, handle, running);
  }

  /** The user chose another account while the turn ran. */
  private async afterMovedTurn(
    handle: AgentHandle,
    { from, to }: { from: Account; to: Account },
    failure: Failure | null,
    endedAt: number,
  ): Promise<void> {
    if (failure?.limited) await this.noteLimit(from, failure.message, handle);
    const move = this.pending.get(handle.id) ?? { reason: "manual" };
    const applied = await this.reopen(handle, from, to, move);
    if (applied === "after_turn" || !failure || !(failure.limited || failure.cause)) return;
    await this.resume(handle, to, failure.limited ? CONTINUE_PROMPT : FAILURE_PROMPT, endedAt);
  }

  private async readFailure(
    account: Account,
    error: { message: string; code?: string },
  ): Promise<Failure> {
    const limited = await this.isLimit(account, error);
    return { message: error.message, limited, cause: limited ? null : passingCause(error) };
  }

  private async afterFailedTurn(
    agent: HookAgent,
    handle: AgentHandle,
    account: Account,
    { message, limited, cause }: Failure,
    failedAt: number,
    paseo: Paseo,
  ): Promise<void> {
    if (limited) return this.afterLimit(agent, handle, account, message, failedAt);
    if (isForeignSessionMessage(message)) return this.openNewSession(handle, account, paseo);
    if (cause) return this.afterFailure(handle, account, { message, cause }, failedAt);
    // Refused for good, or in words nothing knows: the user reads it, and decides.
    await this.waits.end(handle.id, "over");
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
          isPreferred: account.id === (await store.preferred(account.kind)),
          isShared: account.adopted !== undefined,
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
      await this.deps.store.uses.close(account.id);
      await erase();
      return 0;
    } finally {
      this.deps.store.uses.open(account.id);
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
    return account?.kind === kind && isOpen(account) && !this.leaving.has(account.id)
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
    return account;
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
          threshold: account.threshold,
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
    if (!settings.auto) return this.wait(agent.id, handle, account, [], until);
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
    const { window } = standing(current.windows, model, settings, now, current.threshold);
    await this.waits.act(agent.id, () =>
      this.moveAndResume(handle, account, target, { reason: "limit", window }, failedAt),
    );
  }

  /** The CLI gave up on a failure that passes by itself: the turn is asked again, later and later. */
  private async afterFailure(
    handle: AgentHandle,
    account: Account,
    { message, cause }: { message: string; cause: FailureCause },
    failedAt: number,
  ): Promise<void> {
    await handle.refresh();
    if (!handle.current() || handle.archivedAt || this.wroteSince(handle.id, failedAt)) return;
    const saved = await this.waits.get(handle.id);
    const ran = failedAt - (this.turnsStarted.get(handle.id) ?? failedAt);
    const next = (ran < PROGRESS_MS ? (saved?.tries ?? 0) : 0) + 1;
    const row = { ...NO_DETAIL, from: await this.describe(account), to: null, cause };
    if (next > MAX_TRIES) {
      await this.waits.end(handle.id, "over");
      const tries = { next, max: MAX_TRIES };
      return this.note(handle, account, null, {
        event: "gave_up",
        reason: "failure",
        cause,
        tries,
      });
    }
    const said = (parseReset(message, failedAt) ?? failedAt) - failedAt;
    const delay = Math.max(retryDelay(next, handle.id), said <= SAID_DELAY_MS ? said + 1_000 : 0);
    const until = failedAt + delay;
    const text = cause === "process" ? await this.withUnanswered(handle) : FAILURE_PROMPT;
    if (this.wroteSince(handle.id, failedAt)) return;
    await this.waits.open(
      handle.id,
      {
        until,
        accountId: account.id,
        attempts: saved?.attempts ?? 0,
        text,
        cause,
        tries: next,
      },
      {
        ...row,
        event: "retrying",
        reason: "failure",
        until,
        tries: { next, max: MAX_TRIES },
      },
    );
  }

  /** A CLI that died before it did anything may not have kept the message: it is said again. */
  private async withUnanswered(handle: AgentHandle): Promise<string> {
    const { entries } = await handle.timeline.refetch({
      direction: "tail",
      limit: 1,
      wholeTurns: true,
    });
    const items = entries.map(({ item }) => item);
    const asked = items.findLast((item) => item.type === "user_message");
    const worked = items.some(({ type }) => type === "tool_call" || type === "reasoning");
    if (worked || asked?.type !== "user_message" || !isWrittenByUser(asked)) return FAILURE_PROMPT;
    return `${FAILURE_PROMPT}\n\nThe message it was to answer:\n\n${asked.text}`;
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
    const saved = await this.waits.get(handle.id);
    // Written before the move: a stop between the two still resumes the turn.
    await store.setWait(handle.id, {
      until: now(),
      accountId: to.id,
      attempts: saved?.attempts ?? 0,
      text,
      messageId: null,
      cause: null,
      tries: 0,
      row: saved?.row ?? null,
      handed: saved?.handed ?? null,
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
      return this.waits.postpone(handle.id);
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
    const tightest = standing(windows, model, settings, now, account.threshold);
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
        threshold: windowThreshold(tightest.window, settings, account.threshold),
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
    if (this.wroteSince(handle.id, since)) return void (await this.waits.end(handle.id, "over"));
    const saved = (await store.waits())[handle.id];
    const messageId = saved?.messageId ?? pluginMessageId("accounts");
    const wait: Wait = {
      attempts: saved?.attempts ?? 0,
      tries: saved?.tries ?? 0,
      cause: saved?.cause ?? null,
      row: saved?.row ?? null,
      handed: saved?.handed ?? null,
      until: now(),
      accountId: account.id,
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
      return this.waits.postpone(handle.id);
    }
    await this.waits.sent(handle.id, wait);
  }

  /** The user moved a chat that waits: it goes on there as soon as that account can. */
  private async waitOn(handle: AgentHandle, account: Account): Promise<void> {
    const { store, now } = this.deps;
    const wait = await this.waits.get(handle.id);
    if (!wait) return;
    if (!wait.pending) return void (await this.waits.end(handle.id, "over"));
    const limited = await store.limitedUntil(account.id, handle.current()?.model ?? null);
    const until = limited !== null && limited > now() ? limited + RESET_MARGIN_MS : now();
    const text = wait.messageId || wait.cause ? wait.text : CONTINUE_PROMPT;
    await this.waits.change(handle.id, { until, accountId: account.id, text });
    await this.waits.schedule();
  }

  async resumeTurns(paseo: Paseo, turns: readonly TurnToResume[]): Promise<void> {
    this.attach(paseo);
    const waits = turns.map(({ agentId, key, text, until }) => ({
      agentId,
      wait: {
        until: until ?? 0,
        accountId: "",
        attempts: 0,
        text,
        messageId: handedMessageId(key),
        cause: null,
        tries: 0,
        row: null,
        handed: key,
      },
    }));
    const taken = new Set(await this.waits.take(waits));
    for (const { agentId, why, until } of turns) {
      if (!taken.has(agentId) || why !== "limit" || !until || until <= this.deps.now()) continue;
      const handle = paseo.agents.ref(agentId);
      await handle.refresh();
      const agent = handle.current();
      const account = agent && (await this.accountOf(agent));
      if (!account) continue;
      const row = { ...NO_DETAIL, from: await this.describe(account), to: null, until };
      await this.waits.show(agentId, { ...row, event: "waiting", reason: "limit" });
    }
  }

  /**
   * a1pa's accounts are open: a chat that names one and was opened meanwhile runs on the CLI's own
   * login. One at work changes once its turn ends, like any other.
   */
  async rejoin(paseo: Paseo): Promise<void> {
    for (const [agentId, running] of Array.from(this.opened)) {
      const handle = paseo.agents.ref(agentId);
      try {
        await handle.refresh();
        const agent = handle.current();
        const named = agent && agent.status !== "closed" ? await this.accountOf(agent) : null;
        if (named && named.id !== running && !isAtWork(handle)) await handle.reload();
      } catch (error) {
        this.deps.log("could not open a chat again on its account", error);
      }
    }
  }

  /** Going back to a1pa, which has them. */
  async dropTurns(): Promise<void> {
    const { store } = this.deps;
    for (const [agentId, { handed }] of Object.entries(await store.waits()))
      if (handed) await store.setWait(agentId, null);
  }

  /** The agents a turn of a1pa's is still to be resumed on. */
  async turnsWaiting(): Promise<string[]> {
    const waits = Object.entries(await this.deps.store.waits());
    return waits.filter(([, { handed, text }]) => handed && text !== "").map(([id]) => id);
  }

  /** The user's Stop on a wait. False when the chat had already gone on. */
  async stopWaiting(agentId: string): Promise<boolean> {
    let stopped = false;
    await this.waits.act(agentId, async () => {
      if ((await this.waits.get(agentId))?.pending)
        stopped = await this.waits.end(agentId, "stopped");
    });
    return stopped;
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
    const attempts = ((await this.waits.get(agentId))?.attempts ?? 0) + 1;
    if (attempts > MAX_WAITS) {
      await this.waits.end(agentId, "over");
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
    await this.waits.open(
      agentId,
      {
        until: first,
        accountId: account.id,
        attempts,
        text: RESET_PROMPT,
        cause: null,
        tries: 0,
      },
      {
        ...NO_DETAIL,
        event: "waiting",
        reason: "limit",
        until: first,
        from: await this.describe(account),
        to: null,
      },
    );
  }

  private async wake(agentId: string): Promise<void> {
    const { store } = this.deps;
    this.tried.delete(agentId);
    const handle = this.paseo!.agents.ref(agentId);
    await handle.refresh();
    const agent = handle.current();
    const account = agent && !agent.archivedAt ? await this.accountOf(agent) : null;
    // Nobody is left to tell.
    if (!agent || !account) return store.setWait(agentId, null);
    if (await this.waits.isOnlyToTell(agentId)) return this.waits.tellTaken(agentId);
    // A turn the user started takes the wait back by itself.
    if (agent.status === "running" || agent.status === "initializing")
      return this.waits.postpone(agentId);
    const wait = await this.waits.get(agentId);
    if (!wait?.pending) return;
    const now = this.deps.now();
    // Asked again as it is: after a failure on the same account, or for a message already tried.
    if (wait.messageId || wait.cause) return this.resume(handle, account, wait.text, now);
    const { current, candidates } = await this.candidates(
      account.kind,
      account.id,
      agent.model,
      DECISION_WAIT_MS,
    );
    const target = await this.elsewhere({ candidates, current, model: agent.model, now });
    if (target) return this.moveAndResume(handle, account, target, { reason: "reset" }, now);
    await this.resume(handle, account, wait.text || RESET_PROMPT, now);
  }

  /** Where a chat whose own account is still at its limit goes on, switching being on. */
  private async elsewhere({
    current,
    ...input
  }: Omit<PickInput, "settings" | "current"> & {
    current: Candidate | undefined;
  }): Promise<Account | null> {
    const settings = await this.deps.settings();
    if (!settings.auto || !current || (current.limitedUntil ?? 0) <= input.now) return null;
    return this.deps.store.find(pickAfterLimit({ ...input, current, settings })?.id);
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
      ...NO_DETAIL,
      ...row,
      from: await this.describe(from),
      to: to ? await this.describe(to) : null,
    };
    await handle.timeline
      .append({ type: "plugin", id: `account-${crypto.randomUUID()}`, ...SWITCH_ROW, data })
      .catch((error: unknown) => this.deps.log("could not add a line to the chat", error));
  }
}
