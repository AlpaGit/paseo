import path from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type {
  Problem,
  Stage,
  SwitchPlan,
  SwitchState,
  Working,
} from "../../shared/switch/contracts.js";
import type { A1paAccounts, Adoption } from "../accounts/adopt.js";
import type { AccountsForSwitch } from "../accounts/for-switch.js";
import { A1paMissingError, A1paOutdatedError } from "../import/a1pa.js";
import type { ProviderEntry } from "../import/catalog.js";
import type { Header } from "../import/format.js";
import type { ImportHost } from "../import/host.js";
import type { Importer } from "../import/importer.js";
import { agentIdOf, type Plan } from "../import/plan.js";
import { NoRoomError, type Need } from "../import/room.js";
import { isWrittenByPlugin } from "../message-origin.js";
import { listChats } from "../rooms/chats.js";
import { A1paAppError, NOTHING_DONE, type A1paApp, type Back } from "./a1pa-app.js";
import type { SwitchFile, SwitchJournal, Work } from "./journal.js";
import { countAll, isWhole, listLeftovers, mayGoOn, planTimerStarts, planWork } from "./plan.js";
import { cutHereWords, isResume } from "./words.js";

type Paseo = PluginHandlerContext["paseo"];

/** One conversation's queue after another, so that a hundred do not start at once. */
const BETWEEN_STARTS_MS = 1_500;

/** Rows read back to find what a turn answers. */
const ASKED_WITHIN = 200;
const RETRY_MS = 30_000;
/** Tries before what does not start is told to the user instead. */
const START_TRIES = 5;

/** The stages a1pa still has its work in. */
const BEFORE_IT_LEFT: ReadonlySet<Stage> = new Set(["preparing", "asking", "leaving"]);

const NOTHING = {
  done: 0,
  total: 0,
  title: null,
  working: null,
} satisfies Partial<SwitchState>;

/** The parts of this plugin the move goes through, each its own way of not doing a thing twice. */
export interface SwitchParts {
  accounts: AccountsForSwitch;
  takeQuestions(work: Work, setId: string, askedAt: number): Promise<void>;
  takeGoal(paseo: Paseo, work: Work): Promise<boolean>;
  followGoal(paseo: Paseo, agentId: string): Promise<void>;
  pauseGoals(agentIds: readonly string[]): Promise<void>;
  carrySettings(paseo: Paseo, header: Header): Promise<void>;
}

interface SwitcherDeps {
  journal: SwitchJournal;
  importer: Importer;
  host(): ImportHost;
  a1pa: A1paApp;
  parts(): SwitchParts;
  catalog(paseo: Paseo): Promise<readonly ProviderEntry[]>;
  projectKeyOf(paseo: Paseo): (agentIds: readonly string[]) => Promise<string | null>;
  requireRoom(needs: readonly Need[]): Promise<void>;
  /** Paseo's own folder. */
  home: string;
  now(): number;
  newId(): string;
  /** Resolves after `ms`, or as soon as it is aborted; keeps no process alive. */
  wait(ms: number, signal: AbortSignal): Promise<void>;
}

/** What stops a move: `cause` is what a1pa or the disk said. */
class SwitchError extends Error {
  constructor(readonly problem: Problem) {
    super(problem.detail || problem.kind);
  }
}

/**
 * The whole move from a1pa, a stage at a time, each on the disk before it begins and safe to do
 * again: the daemon goes on from the last one. Nothing starts here before a1pa has let go and all
 * it holds was counted here; until then, whatever goes wrong puts a1pa back as it was.
 */
export class Switcher {
  private readonly listeners = new Set<(state: SwitchState) => void>();
  private view: Pick<SwitchState, "done" | "total" | "title" | "working"> = NOTHING;
  private paseo: Paseo | null = null;
  private abort: AbortController | null = null;
  private running: Promise<void> = Promise.resolve();
  private isStopping = false;
  private startTries = 0;

  constructor(private readonly deps: SwitcherDeps) {}

  follow(listener: (state: SwitchState) => void): () => void {
    this.listeners.add(listener);
    listener(this.state());
    return () => this.listeners.delete(listener);
  }

  state(): SwitchState {
    const { stage, problem, counts, work, sent, leftovers, seen, doneAt } = this.file;
    const goesOn = work.filter(isMoving);
    return {
      ...this.view,
      stage,
      problem,
      counts,
      goesOn: goesOn.length,
      waiting: goesOn.filter(({ agentId }) => !sent.includes(agentId)).length,
      leftovers,
      seen,
      doneAt,
    };
  }

  async plan(): Promise<{ plan: SwitchPlan } | { problem: Problem }> {
    try {
      const look = await this.deps.importer.look([]);
      if (look.state === "missing" || look.state === "outdated")
        return { problem: { kind: look.state, detail: "" } };
      if (look.state === "failed") return { problem: { kind: "failed", detail: look.message } };
      const { projects, timers, files } = look.found;
      const { header, plan } = await this.deps.importer.read();
      await this.requireRoom(plan);
      return {
        plan: {
          chats: projects.reduce(
            (sum, { chats }) => chats.reduce((all, { children }) => all + 1 + children, sum),
            0,
          ),
          projects: projects.filter(({ folder }) => folder !== null).length,
          accounts: header.connectors.filter(({ kind }) => kind.endsWith("-account")).length,
          timers: timers.length,
          files: files
            .filter(({ state }) => state === "new")
            .map(({ folder, name }) => ({ folder, name })),
        },
      };
    } catch (error) {
      return { problem: problemOf(error) };
    }
  }

  /** The user's one gesture. */
  async start(paseo: Paseo, files: readonly string[]): Promise<void> {
    if (this.file.stage !== "idle" && this.file.stage !== "done")
      throw new Error("The move is under way already");
    await this.set({
      id: this.deps.newId(),
      stage: "preparing",
      files: [...files],
      now: false,
      accounts: {},
      work: [],
      timers: [],
      sent: [],
      counts: [],
      leftovers: [],
      problem: null,
      seen: false,
      doneAt: null,
    });
    this.goOn(paseo);
  }

  /** a1pa's work stops where it is, or ends first. */
  async choose(paseo: Paseo, now: boolean): Promise<void> {
    if (this.file.stage !== "asking" && this.file.stage !== "leaving") return;
    await this.interrupt();
    await this.set({ stage: "leaving", now });
    this.goOn(paseo);
  }

  /** Until a1pa quit: it goes on as if nothing had been asked. What came here stays, at rest. */
  async cancel(): Promise<void> {
    if (!BEFORE_IT_LEFT.has(this.file.stage)) return;
    await this.interrupt();
    // It may have left just before; nothing started here.
    const hasLeft = (await this.deps.a1pa.look().catch(() => undefined)) === null;
    if (hasLeft) await this.deps.a1pa.takeBack(NOTHING_DONE, this.backFile());
    await this.set({ stage: "idle", problem: null, seen: true });
  }

  async see(): Promise<void> {
    if (this.file.stage === "done") await this.set({ seen: true });
  }

  /** What a1pa would not have: the conversations gone on here, and those born here. */
  async lookBack(paseo: Paseo): Promise<{ goneOn: number; born: number }> {
    const { plan } = await this.deps.importer.read();
    const imported = new Set(plan.chats.map(({ chat }) => agentIdOf(chat.id)));
    const chats = await listChats(paseo);
    return {
      goneOn: (await this.movedChats()).length,
      born: [...chats.keys()].filter((id) => !imported.has(id)).length,
    };
  }

  async goBack(paseo: Paseo): Promise<void> {
    if (this.file.stage !== "done") throw new Error("There is no move to go back from");
    await this.set({ stage: "returning", problem: null });
    this.goOn(paseo);
  }

  /** The daemon started: what a stop cut goes on. */
  async daemonStarted(paseo: Paseo): Promise<void> {
    this.paseo = paseo;
    const { stage } = this.file;
    if (stage === "idle") return;
    // What was left running is looked at anew.
    if (stage === "asking") await this.set({ stage: "preparing" });
    if (stage === "starting" || stage === "done") {
      // a1pa took its work back by its own command: the two would do it twice.
      const isBack = await this.deps.a1pa.look().then(
        (working) => working !== null,
        () => false,
      );
      if (isBack) {
        await this.stopHere();
        await this.set({ stage: "idle", seen: true });
        return;
      }
    }
    if (stage !== "done") this.goOn(paseo);
  }

  /** A chat's turn was taken up: what a1pa had queued behind it follows. */
  async turnTaken(agentId: string): Promise<void> {
    const work = this.file.work.find((one) => one.agentId === agentId);
    if (this.paseo && work) await this.sendMessages(this.paseo, work);
  }

  /** Whether the tidying waits: nothing goes before the user saw that all is here. */
  get isUnseen(): boolean {
    return !this.file.seen;
  }

  /** Whether the agents that came from a1pa work here now. */
  get isHere(): boolean {
    return this.file.stage === "starting" || this.file.stage === "done";
  }

  async stop(): Promise<void> {
    this.isStopping = true;
    await this.interrupt();
  }

  /** Resolves once the stages at work ended, for now. */
  settled(): Promise<void> {
    return this.running;
  }

  private get file(): SwitchFile {
    return this.deps.journal.data;
  }

  private async set(change: Partial<SwitchFile>): Promise<void> {
    await this.deps.journal.set(change);
    if (change.stage) this.view = NOTHING;
    this.tell();
  }

  private show(change: Partial<typeof this.view>): void {
    this.view = { ...this.view, ...change };
    this.tell();
  }

  private tell(): void {
    const state = this.state();
    for (const listener of this.listeners) listener(state);
  }

  private async interrupt(): Promise<void> {
    this.abort?.abort();
    await this.deps.importer.stop();
    await this.running;
  }

  private goOn(paseo: Paseo): void {
    this.paseo = paseo;
    const abort = new AbortController();
    this.abort = abort;
    this.running = this.running
      .then(() => this.runStages(paseo, abort.signal))
      .catch((error: unknown) => this.fail(error, abort.signal))
      .catch((error: unknown) => console.warn("[switch] its journal could not be written", error));
  }

  private async runStages(paseo: Paseo, signal: AbortSignal): Promise<void> {
    const stages: Partial<Record<SwitchFile["stage"], () => Promise<void>>> = {
      preparing: () => this.prepare(paseo),
      leaving: () => this.handOver(signal),
      checking: () => this.check(paseo),
      starting: () => this.startWork(paseo, signal),
      returning: () => this.giveBack(paseo),
    };
    for (let run = stages[this.file.stage]; run; run = stages[this.file.stage]) {
      await run();
      if (signal.aborted) return;
    }
  }

  private async fail(error: unknown, signal: AbortSignal): Promise<void> {
    if (signal.aborted || this.isStopping) return;
    console.warn(`[switch] stopped while ${this.file.stage}`, error);
    const problem = problemOf(error);
    switch (this.file.stage) {
      case "checking":
        // Nothing started here: a1pa takes up its work as after any quit.
        await this.reopenA1pa();
        await this.set({ stage: "idle", problem, seen: true });
        return;
      case "starting":
      case "returning":
        // a1pa is behind already, or ahead: only the same way ends well.
        await this.set({ problem });
        void this.retry(signal);
        return;
      default:
        await this.set({ stage: "idle", problem, seen: true });
    }
  }

  private async retry(signal: AbortSignal): Promise<void> {
    await this.deps.wait(RETRY_MS, signal);
    if (this.paseo && !signal.aborted) this.goOn(this.paseo);
  }

  private async reopenA1pa(): Promise<void> {
    try {
      await this.deps.a1pa.takeBack(NOTHING_DONE, this.backFile());
    } catch (error) {
      console.warn("[switch] a1pa could not be opened again", error);
    }
  }

  private async prepare(paseo: Paseo): Promise<void> {
    await this.requireRoom((await this.deps.importer.read()).plan);
    await this.bring(paseo, false);
    const working = await this.deps.a1pa.look();
    // The messages are here: what is left to write is known, a1pa still at work.
    await this.requireRoom((await this.deps.importer.read()).plan, working);
    // What an agent left running would stop with a1pa: that is the user's to say.
    const asks = (working?.left_running.length ?? 0) > 0;
    await this.set({ stage: asks ? "asking" : "leaving" });
    this.show({ working });
  }

  private async requireRoom(plan: Plan, working: Working | null = null): Promise<void> {
    const atWork = new Set(working?.turns.map(({ id }) => id));
    await this.deps.requireRoom(
      await this.deps.importer.needs(plan, (chat) => mayGoOn(chat, atWork)),
    );
  }

  /** Everything a1pa holds, as it stands now. */
  private async bring(paseo: Paseo, isFinal: boolean): Promise<void> {
    const { importer, catalog, projectKeyOf } = this.deps;
    const { header } = await importer.read();
    const adoption = await this.deps.parts().accounts.adoptAccounts(accountsOf(header));
    await this.set({
      accounts: adoption.accounts,
      leftovers: accountLeftovers(adoption),
    });
    const stop = importer.follow(({ done, total, title }) => this.show({ done, total, title }));
    try {
      await importer.start(
        {
          except: [],
          files: isFinal ? this.file.files : [],
          move: { accounts: new Map(Object.entries(adoption.accounts)), isFinal },
        },
        await catalog(paseo),
        projectKeyOf(paseo),
      );
      const { error } = await importer.settled();
      if (error) {
        // A disk that filled up meanwhile is said as such.
        await this.deps.requireRoom([{ folder: this.deps.home, bytes: 0 }]);
        throw new SwitchError({ kind: "failed", detail: error });
      }
    } finally {
      stop();
    }
  }

  private async handOver(signal: AbortSignal): Promise<void> {
    const handed = await this.deps.a1pa.handOver({
      now: this.file.now,
      signal,
      onWorking: (working: Working) => this.show({ working }),
    });
    if (handed.moved) return this.set({ stage: "checking" });
    if (!signal.aborted) throw new SwitchError(handed.problem);
  }

  /** a1pa is closed: the rest comes, then both sides are counted, before anything starts. */
  private async check(paseo: Paseo): Promise<void> {
    const { importer, host, now } = this.deps;
    // The mark is looked at again: a daemon that went on from here did not see it.
    if ((await this.deps.a1pa.look()) !== null) return this.set({ stage: "leaving" });
    await this.bring(paseo, true);
    const catalog = await this.deps.catalog(paseo);
    const { header, plan, ledger, timers } = await importer.read(catalog);
    const { files, rooms } = await importer.lookAround(header, plan);
    const at = now();
    const work = planWork(header, plan, this.file.id, at);
    const counts = await countAll(plan, { host: host(), ledger, timers, work, rooms });
    await this.set({ counts });
    if (!isWhole(counts)) {
      const gaps = counts.filter(({ there, here }) => here < there);
      const detail = gaps.map(({ what, there, here }) => `${what} ${here}/${there}`).join(", ");
      throw new SwitchError({ kind: "gap", detail });
    }
    const goesOn = new Set(work.map(({ agentId }) => agentId));
    await this.deps.requireRoom(await importer.needs(plan, ({ id }) => goesOn.has(agentIdOf(id))));
    await this.deps.parts().carrySettings(paseo, header);
    // From this line on the work is Paseo's.
    await this.set({
      stage: "starting",
      work,
      timers: planTimerStarts(timers, ledger, work, at),
      leftovers: [...this.file.leftovers, ...listLeftovers(header, plan, files)],
    });
  }

  private async startWork(paseo: Paseo, signal: AbortSignal): Promise<void> {
    const host = this.deps.host();
    const parts = this.deps.parts();
    const { work, timers, id } = this.file;
    await parts.accounts.openAdopted();
    // One that fails holds none of the others.
    const failed = new Map<string, unknown>();
    const attempt = async <T>(agentId: string, run: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await run();
      } catch (error) {
        console.warn(`[switch] ${agentId} does not go on yet`, error);
        failed.set(agentId, error);
      }
    };
    // Before any of them ends a turn, so that its parent hears of it.
    for (const { agentId, parentAgentId } of work.filter(isMoving)) {
      if (parentAgentId) await attempt(agentId, () => host.followChild(parentAgentId, agentId));
    }
    const atRest: string[] = [];
    for (const one of work) {
      if (one.questions.length > 0)
        await attempt(one.agentId, () =>
          parts.takeQuestions(one, `a1pa-${id}-${one.agentId}`, this.deps.now()),
        );
      if (!one.goal) continue;
      const needsTurn = await attempt(one.agentId, () => parts.takeGoal(paseo, one));
      if (needsTurn && !isMoving(one)) atRest.push(one.agentId);
    }
    for (const { scheduleId, next } of timers) {
      // Before a stop, it was started, and may have ended its last run.
      if ((await host.scheduleStatus(scheduleId)) !== "paused") continue;
      await attempt(scheduleId, () => host.resumeSchedule(scheduleId, next ?? undefined));
    }
    await parts.accounts.resumeTurns(
      work.flatMap(({ agentId, resume }) =>
        resume
          ? [{ key: `${id}-${agentId}`, agentId, why: resume.why, until: null, text: resume.text }]
          : [],
      ),
    );
    // The turns taken up are followed by their own queues: `turnTaken`.
    for (const one of work) {
      if (one.resume || one.messages.length === 0) continue;
      if (signal.aborted) return;
      const isSent = await attempt(one.agentId, () => this.sendMessages(paseo, one));
      if (isSent) await this.deps.wait(BETWEEN_STARTS_MS, signal);
    }
    for (const agentId of atRest) {
      if (signal.aborted) return;
      await attempt(agentId, () => parts.followGoal(paseo, agentId));
      await this.deps.wait(BETWEEN_STARTS_MS, signal);
    }
    if (signal.aborted) return;
    const [error] = failed.values();
    this.startTries += 1;
    if (failed.size > 0 && this.startTries < START_TRIES) throw error;
    const leftovers = await Promise.all(
      [...failed.keys()].map(async (agentId) => ({
        kind: "not_started" as const,
        what: (await host.record(agentId))?.title ?? agentId,
      })),
    );
    await this.set({
      stage: "done",
      doneAt: this.deps.now(),
      problem: null,
      leftovers: [...this.file.leftovers, ...leftovers],
    });
  }

  /** In order, each under its own id: what Paseo has already changes nothing. */
  private async sendMessages(paseo: Paseo, { agentId, messages }: Work): Promise<boolean> {
    if (this.file.sent.includes(agentId)) return false;
    for (const { id, text, from } of messages) {
      await paseo.agents.ref(agentId).send(text, {
        messageId: id,
        activeTurnBehavior: "queue",
        ...(from ? { sourceAgentId: from } : {}),
      });
    }
    await this.set({ sent: [...this.file.sent, agentId] });
    return true;
  }

  private async giveBack(paseo: Paseo): Promise<void> {
    // Kept before anything stops: cut here, the way back still knows what was under way.
    if (!this.file.back) await this.set({ back: await this.whatWentOn(paseo) });
    await this.stopHere();
    await this.deps.a1pa.takeBack(this.file.back ?? NOTHING_DONE, this.backFile());
    await this.set({ stage: "idle", problem: null, seen: true, back: null });
  }

  /** a1pa's ids of the conversations that did something here, or were to. */
  private async movedChats(): Promise<string[]> {
    const goneOn = await this.deps.importer.continuedChats();
    const moved = new Set(this.file.work.filter(isMoving).map(({ agentId }) => agentId));
    const { plan } = await this.deps.importer.read();
    return plan.chats
      .map(({ chat }) => chat.id)
      .filter((id) => goneOn.has(id) || moved.has(agentIdOf(id)));
  }

  private async whatWentOn(paseo: Paseo): Promise<Back> {
    const waiting = new Set(await this.deps.parts().accounts.turnsWaiting());
    const wentOn: string[] = [];
    const toSend: Record<string, string[]> = {};
    for (const id of await this.movedChats()) {
      const agentId = agentIdOf(id);
      const agent = paseo.agents.ref(agentId);
      const asked = await askedOf(agent);
      const { items } = await agent.queue.list();
      // Its turn is a1pa's own to take up, and what a1pa had behind it with it.
      const isStillTheirs = waiting.has(agentId) || (asked !== null && isResume(asked));
      const kept = new Set(
        this.file.work.find((one) => one.agentId === agentId)?.messages.map((one) => one.id),
      );
      const left = items
        .filter((item) => !isStillTheirs || !kept.has(item.id))
        .map(({ text }) => text);
      if (!isStillTheirs) wentOn.push(id);
      if (!isStillTheirs && asked !== null) left.unshift(cutHereWords(asked));
      if (left.length > 0) toSend[id] = left;
    }
    return { wentOn, toSend };
  }

  /** What came from a1pa does nothing more here. */
  private async stopHere(): Promise<void> {
    const { importer } = this.deps;
    const host = this.deps.host();
    const parts = this.deps.parts();
    for (const scheduleId of await importer.scheduleIds()) {
      if ((await host.scheduleStatus(scheduleId)) === "active")
        await host.pauseSchedule(scheduleId);
    }
    await parts.accounts.giveBackAccounts();
    const agentIds = await importer.agentIds();
    await parts.pauseGoals(agentIds);
    for (const agentId of agentIds) {
      if (!host.isBusy(agentId)) continue;
      const queue = this.paseo?.agents.ref(agentId).queue;
      const items = (await queue?.list())?.items ?? [];
      for (const { id } of items) await queue?.withdraw(id);
      await host.stopTurn(agentId);
    }
  }

  private backFile(): string {
    return path.join(this.deps.home, "alpa", "went-on.json");
  }
}

/** What an agent's unfinished turn answers; null when it is at rest. */
async function askedOf(agent: ReturnType<Paseo["agents"]["ref"]>): Promise<string | null> {
  const { entries } = await agent.timeline.refetch({ direction: "tail", limit: ASKED_WITHIN });
  if (agent.status !== "running" && agent.status !== "error") return null;
  for (const { item } of entries.toReversed()) {
    // A resume after a limit or a failure asks nothing of its own.
    if (item.type === "user_message" && !isWrittenByPlugin(item, "accounts")) return item.text;
    // Paseo shows what other agents, wake-ups and schedules ask as a call of a tool.
    if (
      item.type === "tool_call" &&
      item.callId.startsWith("paseo-") &&
      item.detail.type === "plain_text" &&
      item.detail.text
    )
      return item.detail.text;
  }
  return null;
}

function isMoving({ resume, messages }: Work): boolean {
  return resume !== null || messages.length > 0;
}

function problemOf(error: unknown): Problem {
  if (error instanceof SwitchError || error instanceof A1paAppError) return error.problem;
  if (error instanceof NoRoomError) {
    const { disk, needed, free } = error;
    return { kind: "no_room", detail: "", room: { disk, needed, free } };
  }
  if (error instanceof A1paMissingError) return { kind: "missing", detail: "" };
  if (error instanceof A1paOutdatedError) return { kind: "outdated", detail: "" };
  return { kind: "failed", detail: error instanceof Error ? error.message : String(error) };
}

function accountsOf({ connectors, settings }: Header): A1paAccounts {
  const rules = settings.switch as
    | (A1paAccounts["switch"] & { window?: Record<string, number> })
    | undefined;
  const preferred = (settings.default_pick as { connector?: string } | undefined)?.connector;
  return {
    connectors,
    ...(rules ? { switch: { ...rules, lines: rules.window ?? {} } } : {}),
    ...(preferred ? { preferred } : {}),
  };
}

function accountLeftovers({ notes, left }: Adoption): SwitchFile["leftovers"] {
  const kinds = {
    signed_out: "account_signed_out",
    folder_gone: "account_folder_gone",
    not_shared: "account_not_shared",
  } as const;
  return [
    ...notes.map(({ name, connector, state }) => ({ kind: kinds[state], what: name ?? connector })),
    ...left.map(() => ({ kind: "switch_strategy" as const, what: "" })),
  ];
}
