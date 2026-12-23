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
import { AccountsNotReturnedError, type AccountsForSwitch } from "../accounts/for-switch.js";
import { A1paMissingError, A1paOutdatedError } from "../import/a1pa.js";
import type { ProviderEntry } from "../import/catalog.js";
import type { Header } from "../import/format.js";
import type { ImportHost } from "../import/host.js";
import type { Importer } from "../import/importer.js";
import { agentIdOf, type Plan } from "../import/plan.js";
import { NoRoomError, type Need } from "../import/room.js";
import { listChats } from "../rooms/chats.js";
import { A1paAppError, NOTHING_DONE, type A1paApp } from "./a1pa-app.js";
import { closeTo } from "./gate.js";
import type { Captured, QuestionSet, SwitchFile, SwitchJournal, Work } from "./journal.js";
import { countAll, isWhole, listLeftovers, mayGoOn, planTimerStarts, planWork } from "./plan.js";
import { backOf, NOTHING_CAPTURED, stopWork } from "./way-back.js";

type Paseo = PluginHandlerContext["paseo"];

/** One conversation's queue after another, so that a hundred do not start at once. */
const BETWEEN_STARTS_MS = 1_500;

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
  takeQuestions(work: Work, setId: string, set: QuestionSet, askedAt: number): Promise<void>;
  giveBackQuestions(agentIds: readonly string[]): Promise<void>;
  /** Once by move: a goal met since is not made again. */
  takeGoal(paseo: Paseo, work: Work, moveId: string): Promise<boolean>;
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
  /** What asks this app for the work back, for a1pa to keep: `ask-back.ts`. */
  writeAskBack(a1paData: string): Promise<string[]>;
  followAskBack(onAsked: () => void): Promise<() => void>;
  /** As the daemon starts: a1pa was looked at, what came from it may work. */
  checked(): void;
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
  private unfollowAsk: (() => void) | null = null;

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
    await this.set({ stage: hasLeft ? "reopening" : "idle", problem: null, seen: true });
    if (hasLeft && this.paseo) this.goOn(this.paseo);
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
    this.unfollowAsk?.();
    await this.set({ stage: "returning", problem: null, back: null });
    this.goOn(paseo);
  }

  /** The daemon started: what a stop cut goes on. */
  async daemonStarted(paseo: Paseo): Promise<void> {
    this.paseo = paseo;
    const { stage } = this.file;
    if (stage === "idle") {
      this.deps.checked();
      return;
    }
    // What was left running is looked at anew.
    if (stage === "asking") await this.set({ stage: "preparing" });
    if (stage === "starting" || stage === "done") {
      // a1pa took its work back by its own command: the two would do it twice.
      const isBack = await this.deps.a1pa.look().then(
        (working) => working !== null,
        () => false,
      );
      if (isBack) {
        // Before anything of it opens.
        closeTo([...(await this.deps.importer.chats()).keys()].map(agentIdOf));
        this.deps.checked();
        await this.stopHere(paseo);
        await this.rest();
        return;
      }
    }
    this.deps.checked();
    if (stage === "done") await this.followAsk();
    else this.goOn(paseo);
  }

  /** A chat's turn was taken up: what a1pa had queued behind it follows. */
  async turnTaken(agentId: string): Promise<void> {
    const work = this.isHere && this.file.work.find((one) => one.agentId === agentId);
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

  /** Whether a chat still has something of a1pa's to take before its wake-ups. */
  isFirstWorkComing(agentId: string): boolean {
    const { work, sent } = this.file;
    return (
      this.isHere &&
      !sent.includes(agentId) &&
      work.some((one) => one.agentId === agentId && isMoving(one))
    );
  }

  async stop(): Promise<void> {
    this.isStopping = true;
    this.unfollowAsk?.();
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

  /** a1pa's own command line can ask for its work while it is here. */
  private async followAsk(): Promise<void> {
    this.unfollowAsk?.();
    this.unfollowAsk = await this.deps.followAskBack(() => {
      const { paseo } = this;
      if (paseo && this.file.stage === "done")
        this.goBack(paseo).catch((error: unknown) => console.warn("[switch]", error));
    });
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
      reopening: () => this.reopen(),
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
        await this.set({ stage: "reopening", problem, seen: true });
        if (this.paseo) this.goOn(this.paseo);
        return;
      case "reopening":
        // Why the move stopped stays said.
        await this.set({ problem: this.file.problem ?? problem });
        void this.retry(signal);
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

  /** a1pa has let go, and nothing began here: until it is open again, nothing works anywhere. */
  private async reopen(): Promise<void> {
    await this.deps.a1pa.takeBack(NOTHING_DONE, this.backFile());
    await this.set({ stage: "idle" });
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
      a1paData: path.dirname(header.files),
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
    const back = await this.deps.writeAskBack(this.file.a1paData);
    if (signal.aborted) return;
    const handed = await this.deps.a1pa.handOver({
      now: this.file.now,
      back,
      signal,
      onWorking: (working: Working) => this.show({ working }),
    });
    if (handed.moved) return this.set({ stage: "checking" });
    if (!signal.aborted) throw new SwitchError(handed.problem);
  }

  /** a1pa is closed: the rest comes, then both sides are counted, before anything starts. */
  private async check(paseo: Paseo): Promise<void> {
    const { importer, host } = this.deps;
    // The mark is looked at again: a daemon that went on from here did not see it.
    if ((await this.deps.a1pa.look()) !== null) return this.set({ stage: "leaving" });
    await this.bring(paseo, true);
    const catalog = await this.deps.catalog(paseo);
    const { header, plan, ledger, timers } = await importer.read(catalog);
    const { files, rooms } = await importer.lookAround(header, plan);
    const work = planWork(header, plan, this.file.id);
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
      timers: planTimerStarts(timers, ledger),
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
      for (const set of one.questions)
        await attempt(one.agentId, () =>
          parts.takeQuestions(one, `a1pa-${id}-${one.agentId}-${set.set}`, set, this.deps.now()),
        );
      if (!one.goal) continue;
      const needsTurn = await attempt(one.agentId, () => parts.takeGoal(paseo, one, id));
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
    await this.followAsk();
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
    const captured = await this.stopHere(paseo);
    const given = new Set(this.file.work.flatMap(({ messages }) => messages.map(({ id }) => id)));
    const back = backOf(this.file.id, captured, { moved: await this.movedChats(), given });
    await this.deps.a1pa.takeBack(back, this.backFile());
    await this.rest();
  }

  /** What came from a1pa is at rest here: the user may go on with it all the same. */
  private async rest(): Promise<void> {
    await this.set({ stage: "idle", problem: null, seen: true, back: null });
    closeTo([]);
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

  /** What came from a1pa does nothing more here, nor what it started; what it was at is kept. */
  private async stopHere(paseo: Paseo): Promise<Captured> {
    const { importer } = this.deps;
    const parts = this.deps.parts();
    const chats = await importer.chats();
    const started = new Set(this.file.timers.map(({ scheduleId }) => scheduleId));
    const schedules = [...(await importer.schedules())].filter(([id]) => started.has(id));
    const way = {
      paseo,
      host: this.deps.host(),
      imported: new Map([...chats].map(([id, end]) => [agentIdOf(id), { id, end }])),
      waiting: new Set(await parts.accounts.turnsWaiting()),
      timers: new Map(schedules),
      keep: async (captured: Captured) => {
        closeTo(captured.agents);
        await this.set({ back: captured });
      },
    };
    await stopWork({ ...way, captured: this.file.back });
    await parts.accounts.giveBackAccounts();
    const agentIds = [...way.imported.keys()];
    await parts.pauseGoals(agentIds);
    await parts.giveBackQuestions(agentIds);
    // A review or a resume that was starting as they stopped.
    return stopWork({ ...way, captured: this.file.back ?? NOTHING_CAPTURED });
  }

  private backFile(): string {
    return path.join(this.deps.home, "alpa", "went-on.json");
  }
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
  if (error instanceof AccountsNotReturnedError)
    return { kind: "accounts_held", detail: error.accounts.join(", ") };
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
