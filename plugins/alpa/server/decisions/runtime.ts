import { randomUUID } from "node:crypto";
import type {
  AgentToolContext,
  PluginHandlerContext,
  PluginNotifications,
} from "@getpaseo/plugin/server";
import type { z } from "zod";
import {
  answerSchema,
  AUTO_KEY,
  type Answer,
  type AutoRow,
  type ChatDecisions,
  type DecisionsState,
  type Question,
} from "../../shared/decisions/contracts.js";
import { answerFits, answerWords, recommendedAnswer } from "../../shared/decisions/questions.js";
import { isWrittenByUser, pluginMessageId } from "../message-origin.js";
import { questionClosed } from "./blocking.js";
import { enqueue, steer } from "./delivery.js";
import type { QuestionsToTake, QuestionToTake } from "./for-switch.js";
import {
  answersMessage,
  arrange,
  askResult,
  nextMessage,
  NOTHING_ASKED,
  readQuestions,
  type askInput,
  type GivenAnswer,
} from "./prompt.js";
import { addDecisions, changeDecision, readRow, shownAnswer, writeRow } from "./rows.js";
import type { Asked, DecisionStore, OutgoingMessage, StoredChat, StoredSet } from "./store.js";

type Paseo = PluginHandlerContext["paseo"];
type Listener = (state: DecisionsState) => void;

interface RuntimeDeps {
  store: DecisionStore;
  readAuto(): Promise<boolean>;
  now(): number;
  log(message: string, error: unknown): void;
}

interface Target {
  agentId: string;
  setId: string;
}

interface Change {
  agentId: string;
  rowId: string;
  index: number;
  revision: number;
  answer: Answer;
}

/** The questions agents ask, from the call of the tool to the message that answers it. */
export class DecisionsRuntime {
  private readonly listeners = new Set<Listener>();
  /** One delivery at a time per chat, so its answers arrive in the order they were given. */
  private readonly deliveries = new Map<string, Promise<void>>();
  /** One change at a time per chat: each starts from what the one before it left. */
  private readonly changes = new Map<string, Promise<unknown>>();
  private readonly failed = new Set<string>();
  private auto = false;
  private readonly ready: Promise<void>;

  constructor(private readonly deps: RuntimeDeps) {
    this.ready = this.load();
    // Every entry point awaits it and reports its failure.
    this.ready.catch(() => undefined);
  }

  private async load(): Promise<void> {
    await this.deps.store.load();
    this.auto = await this.deps.readAuto();
  }

  setAuto(auto: boolean): void {
    this.auto = auto;
    this.emit();
  }

  async follow(listener: Listener): Promise<() => void> {
    await this.ready;
    this.listeners.add(listener);
    listener(this.state());
    return () => this.listeners.delete(listener);
  }

  /** The tool's call. It never waits for the user. */
  async ask(
    input: z.output<typeof askInput>,
    { agent, notifications }: Pick<AgentToolContext, "agent" | "notifications">,
  ): Promise<string> {
    await this.ready;
    const questions = readQuestions(input);
    const next = input.next || null;
    if (questions.length === 0 && !next) return NOTHING_ASKED;
    const auto = this.isAuto(agent.metadata);
    const taken = questions.map((question) => automaticAnswer(question, auto));
    const open = questions.filter((_, index) => taken[index] === null);
    const set: StoredSet = {
      id: randomUUID(),
      askedAt: this.deps.now(),
      questions: open.map((question) => asking(question)),
      next,
    };
    const chat = this.chat(agent.id);
    chat.workspaceId = agent.workspaceId;
    if (next) for (const older of chat.sets) older.next = null;
    if (open.length > 0 || next) chat.sets.push(set);
    chat.automatic = addDecisions(
      chat.automatic,
      questions.flatMap((question, index) => {
        const answer = taken[index];
        return answer ? [{ question, answer }] : [];
      }),
    );
    await this.changed();
    if (open.length > 0) this.notify(notifications, agent, set);
    return askResult(questions, taken, next !== null);
  }

  /** See `DecisionsForSwitch`. */
  async take(
    agentId: string,
    workspaceId: string | null,
    { id, askedAt, next, questions }: QuestionsToTake,
  ): Promise<void> {
    await this.ready;
    const { data } = this.deps.store;
    if (!data.taken.includes(id)) {
      const asked = questions.map(takenQuestion);
      if (!asked.some(isOpen)) throw new Error("These questions wait for no answer");
      data.taken.push(id);
      const chat = this.chat(agentId);
      chat.workspaceId = workspaceId;
      chat.sets.push({ id, askedAt, takenAt: this.deps.now(), questions: asked, next });
    }
    // Written again when known: the write before may be what failed.
    await this.changed();
  }

  /** See `DecisionsForSwitch`. */
  async giveBack(agentIds: readonly string[]): Promise<void> {
    await this.ready;
    const { chats } = this.deps.store.data;
    for (const agentId of agentIds) {
      const chat = chats[agentId];
      if (chat) chat.sets = chat.sets.filter((set) => set.takenAt === undefined);
    }
    await this.changed();
  }

  async answer(
    paseo: Paseo,
    { agentId, setId, index, answer }: Target & { index: number; answer: Answer },
  ): Promise<void> {
    const asked = await this.openQuestion({ agentId, setId, index });
    // Another device answered first.
    if (!asked) return;
    if (!answerFits(asked.question, answer)) throw new Error("This question has no such choice");
    asked.answer = answer;
    await this.settle(paseo, agentId);
  }

  async dismiss(
    paseo: Paseo,
    { agentId, setId, index }: Target & { index: number },
  ): Promise<void> {
    const asked = await this.openQuestion({ agentId, setId, index });
    if (!asked) return;
    asked.dismissed = true;
    await this.settle(paseo, agentId);
    if (asked.question.blocks && !this.isAsking(agentId)) questionClosed(paseo, agentId);
  }

  /** Whether a question it waits for before it acts has no answer yet. */
  isAsking(agentId: string): boolean {
    return this.sets(agentId).some((set) =>
      set.questions.some((asked) => asked.question.blocks && isOpen(asked)),
    );
  }

  async acceptRecommended(
    paseo: Paseo,
    { agentId, setIds }: { agentId: string; setIds: string[] },
  ): Promise<void> {
    await this.ready;
    const sets = this.sets(agentId).filter((set) => setIds.includes(set.id));
    const taken = take(sets, recommendedAnswer);
    if (taken.length > 0) await this.settle(paseo, agentId);
  }

  async startNext(paseo: Paseo, { agentId, setId }: Target): Promise<void> {
    await this.ready;
    const set = this.sets(agentId).find((candidate) => candidate.id === setId);
    if (!set?.next) return;
    this.post(agentId, nextMessage(set.next));
    set.next = null;
    await this.settle(paseo, agentId);
  }

  async setChatAuto(paseo: Paseo, agentId: string, on: boolean): Promise<void> {
    await this.ready;
    await paseo.agents.ref(agentId).setMetadata({ [AUTO_KEY]: on });
    if (!on) return;
    const taken = take(this.sets(agentId), (question) => automaticAnswer(question, true));
    if (taken.length === 0) return;
    const chat = this.chat(agentId);
    chat.automatic = addDecisions(chat.automatic, taken);
    await this.settle(paseo, agentId);
  }

  /**
   * The user's answer in place of one taken for them. False when another device changed it since
   * the user saw it. Saying the same thing twice, as a retry does, sends nothing more.
   */
  async change(paseo: Paseo, change: Change): Promise<boolean> {
    await this.ready;
    const { agentId } = change;
    const previous = this.changes.get(agentId) ?? Promise.resolve();
    const applied = previous.catch(() => undefined).then(() => this.applyChange(paseo, change));
    this.changes.set(agentId, applied);
    try {
      if (!(await applied)) return false;
    } finally {
      if (this.changes.get(agentId) === applied) this.changes.delete(agentId);
    }
    await this.deliver(paseo, agentId);
    return true;
  }

  private async applyChange(
    paseo: Paseo,
    { agentId, rowId, index, revision, answer }: Change,
  ): Promise<boolean> {
    // One that leaves for the chat stays findable: it is written before it goes from memory.
    const row = this.heldRow(agentId, rowId) ?? (await readRow(paseo, agentId, rowId));
    const decision = row?.decisions[index];
    if (!row || !decision) throw new Error("This decision is no longer in the chat");
    const { question } = decision;
    if (!answerFits(question, answer)) throw new Error("This question has no such choice");
    const replaces = answerWords(question, decision.answer);
    const shown = shownAnswer(answer);
    const isCurrent = decision.revision === revision;
    // Words cut in the row may differ further on: only a retry is known to be the same then.
    if (answerWords(question, shown) === replaces && (!isCurrent || shown === answer)) return true;
    if (!isCurrent) return false;
    const changed = changeDecision(row, index, answer);
    const text = answersMessage([{ question, answer, replaces }]);
    const chat = this.deps.store.data.chats[agentId];
    if (chat?.automatic.includes(row)) {
      chat.automatic = chat.automatic.map((other) => (other === row ? changed : other));
      this.post(agentId, text);
    } else this.post(agentId, text, changed);
    await this.changed();
    return true;
  }

  /** The latest of a row the chat does not show yet: of the running turn, or on its way. */
  private heldRow(agentId: string, rowId: string): AutoRow | undefined {
    const { chats, outbox } = this.deps.store.data;
    return (
      chats[agentId]?.automatic.find((row) => row.id === rowId) ??
      outbox.findLast((message) => message.agentId === agentId && message.row?.id === rowId)?.row
    );
  }

  async retry(paseo: Paseo, agentId: string): Promise<void> {
    await this.ready;
    await this.deliver(paseo, agentId);
  }

  async turnStarted(paseo: Paseo, agentId: string): Promise<void> {
    await this.ready;
    if (this.failed.has(agentId)) await this.deliver(paseo, agentId);
    await this.dropReplaced(paseo, agentId);
  }

  async turnEnded(paseo: Paseo, agentId: string): Promise<void> {
    await this.ready;
    await this.writeAutomatic(paseo, agentId);
    await this.turnStarted(paseo, agentId);
  }

  /** The user wrote instead of answering: their message takes the place of what they left. */
  private async dropReplaced(paseo: Paseo, agentId: string): Promise<void> {
    if (this.sets(agentId).length === 0) return;
    const { entries } = await paseo.agents
      .ref(agentId)
      .timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
    const wroteAt = entries.reduce(
      (latest, { item, timestamp }) =>
        isWrittenByUser(item) ? Math.max(latest, Date.parse(timestamp)) : latest,
      0,
    );
    const chat = this.deps.store.data.chats[agentId];
    const replaced = chat?.sets.filter((set) => (set.takenAt ?? set.askedAt) < wroteAt) ?? [];
    if (!chat || replaced.length === 0) return;
    // A question already answered in part keeps its answers until the last one.
    for (const set of replaced) set.next = null;
    chat.sets = chat.sets.filter(
      (set) => !replaced.includes(set) || untold(set.questions).length > 0,
    );
    await this.changed();
  }

  async forget(agentId: string): Promise<void> {
    await this.ready;
    const { data } = this.deps.store;
    const outbox = data.outbox.filter((message) => message.agentId !== agentId);
    if (!data.chats[agentId] && outbox.length === data.outbox.length) return;
    delete data.chats[agentId];
    data.outbox = outbox;
    this.failed.delete(agentId);
    await this.changed();
  }

  private chat(agentId: string): StoredChat {
    return (this.deps.store.data.chats[agentId] ??= {
      workspaceId: null,
      sets: [],
      automatic: [],
    });
  }

  private isAuto(metadata: Readonly<Record<string, unknown>>): boolean {
    const chosen = metadata[AUTO_KEY];
    return typeof chosen === "boolean" ? chosen : this.auto;
  }

  private sets(agentId: string): StoredSet[] {
    return this.deps.store.data.chats[agentId]?.sets ?? [];
  }

  private async openQuestion({
    agentId,
    setId,
    index,
  }: Target & { index: number }): Promise<Asked | null> {
    await this.ready;
    const set = this.sets(agentId).find((candidate) => candidate.id === setId);
    const asked = set?.questions[index];
    return asked && isOpen(asked) ? asked : null;
  }

  /** Sends, in one message, the answers of every set the user is done with. */
  private async settle(paseo: Paseo, agentId: string): Promise<void> {
    const sets = this.sets(agentId);
    const done = sets.filter((set) => !set.questions.some(isOpen));
    const given = done.flatMap((set) => untold(set.questions));
    if (given.length > 0) this.post(agentId, answersMessage(given));
    for (const set of done) {
      const answered = untold(set.questions).length > 0;
      set.questions = [];
      if (answered) set.next = null;
    }
    const chat = this.deps.store.data.chats[agentId];
    if (chat) chat.sets = sets.filter((set) => set.questions.length > 0 || set.next !== null);
    await this.changed();
    await this.deliver(paseo, agentId);
  }

  private post(agentId: string, text: string, row?: AutoRow): void {
    const message = { id: pluginMessageId("decisions"), agentId, text };
    this.deps.store.data.outbox.push(row ? { ...message, row } : message);
  }

  private deliver(paseo: Paseo, agentId: string): Promise<void> {
    const previous = this.deliveries.get(agentId) ?? Promise.resolve();
    const delivery = previous
      .catch(() => undefined)
      .then(() => this.deliverAll(paseo, agentId))
      .finally(() => {
        if (this.deliveries.get(agentId) === delivery) this.deliveries.delete(agentId);
      });
    this.deliveries.set(agentId, delivery);
    return delivery;
  }

  private async deliverAll(paseo: Paseo, agentId: string): Promise<void> {
    const { store } = this.deps;
    for (;;) {
      const message = store.data.outbox.find((candidate) => candidate.agentId === agentId);
      if (!message) return;
      try {
        await enqueue(paseo, message);
        if (message.row) await writeRow(paseo, agentId, message.row);
      } catch (error) {
        this.failed.add(agentId);
        this.emit();
        throw error;
      }
      this.failed.delete(agentId);
      store.data.outbox = store.data.outbox.filter((other) => other !== message);
      await this.changed();
      await this.enterTurn(paseo, message);
    }
  }

  /** The message is safe in the queue: a refusal only means it waits for the turn to end. */
  private async enterTurn(paseo: Paseo, message: OutgoingMessage): Promise<void> {
    try {
      await steer(paseo, message);
    } catch (error) {
      this.deps.log("an answer waits for the turn to end", error);
    }
  }

  /** The daemon is up: what its stop interrupted goes out, and chats that are gone leave. */
  async daemonStarted(paseo: Paseo): Promise<void> {
    await this.ready;
    const { chats, outbox } = this.deps.store.data;
    const agentIds = new Set([...Object.keys(chats), ...outbox.map(({ agentId }) => agentId)]);
    for (const agentId of agentIds)
      this.recoverChat(paseo, agentId).catch((error: unknown) =>
        this.deps.log(`could not recover the decisions of ${agentId}`, error),
      );
  }

  private async recoverChat(paseo: Paseo, agentId: string): Promise<void> {
    const found = await paseo.agents.ref(agentId).refresh();
    if (!found || found.agent.archivedAt) return this.forget(agentId);
    if (found.agent.status !== "running") await this.writeAutomatic(paseo, agentId);
    await this.deliver(paseo, agentId);
  }

  /**
   * Written once the turn is over, under its reply: Paseo folds away what a finished turn did
   * before it, and the user must see what was decided without them.
   */
  private async writeAutomatic(paseo: Paseo, agentId: string): Promise<void> {
    for (;;) {
      const row = this.deps.store.data.chats[agentId]?.automatic[0];
      if (!row) return;
      await writeRow(paseo, agentId, row);
      const chat = this.chat(agentId);
      // One changed during the write is another object: it is written again, over the first.
      chat.automatic = chat.automatic.filter((other) => other !== row);
      await this.changed();
    }
  }

  private notify(
    notifications: PluginNotifications,
    agent: AgentToolContext["agent"],
    set: StoredSet,
  ): void {
    const [first, ...others] = set.questions;
    if (!first) return;
    const more = others.length > 0 ? ` (+${others.length})` : "";
    notifications
      .send({
        title: agent.title ?? "Paseo",
        body: first.question.text + more,
        key: set.id,
        open: { type: "agent", agentId: agent.id },
      })
      .catch((error: unknown) => this.deps.log("could not notify of a question", error));
  }

  private changed(): Promise<void> {
    const { chats } = this.deps.store.data;
    for (const [agentId, chat] of Object.entries(chats))
      if (chat.sets.length === 0 && chat.automatic.length === 0) delete chats[agentId];
    this.emit();
    return this.deps.store.save();
  }

  private emit(): void {
    if (this.listeners.size === 0) return;
    const state = this.state();
    for (const listener of this.listeners) listener(state);
  }

  private state(): DecisionsState {
    const { chats } = this.deps.store.data;
    const agentIds = new Set([...Object.keys(chats), ...this.failed]);
    return {
      auto: this.auto,
      chats: [...agentIds].map(
        (agentId): ChatDecisions => ({
          agentId,
          workspaceId: chats[agentId]?.workspaceId ?? null,
          unsent: this.failed.has(agentId),
          automatic: chats[agentId]?.automatic ?? [],
          sets: this.sets(agentId).map((set) => ({
            id: set.id,
            askedAt: set.askedAt,
            next: set.next,
            given: set.questions.flatMap(({ question, answer }) =>
              answer ? [{ question, answer }] : [],
            ),
            open: set.questions.flatMap((asked, index) =>
              isOpen(asked) ? [{ index, question: asked.question }] : [],
            ),
          })),
        }),
      ),
    };
  }
}

function isOpen(asked: Asked): boolean {
  return asked.answer === null && !asked.dismissed;
}

function asking(question: Question): Asked {
  return { question, answer: null, dismissed: false, told: false, was: null };
}

/** The answers the agent has not read. */
function untold(questions: readonly Asked[]): GivenAnswer[] {
  return questions.flatMap(({ question, answer, told, was }) =>
    answer && !told ? [{ question, answer, ...(was === null ? {} : { replaces: was }) }] : [],
  );
}

/** A question of a1pa's as it is kept here: its choices in our order, and its answer with them. */
function takenQuestion({ question: asked, answer: given, told, was }: QuestionToTake): Asked {
  const { question, order } = arrange(asked);
  // Checked here: one the store cannot read again would lose every other question with it.
  const answer = answerSchema.nullable().parse(given);
  if (answer && !answerFits(question, answer)) throw new Error("This question has no such choice");
  if (answer?.kind === "picked")
    answer.choices = answer.choices
      .map((place) => order.indexOf(place))
      .sort((left, right) => left - right);
  return { ...asking(question), answer, told, was };
}

/** What answers given in a1pa tell the agent, when none is left to wait for; null for nothing. */
export function answersText(questions: readonly QuestionToTake[]): string | null {
  const given = untold(questions.map(takenQuestion));
  return given.length > 0 ? answersMessage(given) : null;
}

/** What automatic decisions take: never a question that blocks, nor one without advice. */
function automaticAnswer(question: Question, auto: boolean): Answer | null {
  return auto && !question.blocks ? recommendedAnswer(question) : null;
}

/** Answers the open questions of `sets` that `pick` has an answer for. */
function take(
  sets: readonly StoredSet[],
  pick: (question: Question) => Answer | null,
): GivenAnswer[] {
  return sets.flatMap((set) =>
    set.questions.filter(isOpen).flatMap((asked) => {
      asked.answer = pick(asked.question);
      return asked.answer ? [{ question: asked.question, answer: asked.answer }] : [];
    }),
  );
}
