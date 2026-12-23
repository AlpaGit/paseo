import { randomUUID } from "node:crypto";
import type {
  AgentToolContext,
  PluginHandlerContext,
  PluginHookPayload,
  PluginNotifications,
} from "@getpaseo/plugin/server";
import type { z } from "zod";
import { GOAL_ROW, type GoalRow, type GoalView } from "../../shared/goal/contracts.js";
import { writeGoalMessage } from "../../shared/goal/message.js";
import { enqueue, steer } from "../decisions/delivery.js";
import { HistoryStore } from "../history/store.js";
import { pluginMessageId } from "../message-origin.js";
import { beforeLastRequest, endOf, readChat, readStretch } from "../review/reading.js";
import type { Reviewers } from "../review/reviewer.js";
import type { ReviewRuntime } from "../review/runtime.js";
import { shorten } from "../review/text.js";
import type { GoalToTake } from "./for-switch.js";
import { goalHost } from "./host.js";
import {
  AGAIN,
  judgePrompt,
  NEXT,
  NONE,
  NOTED,
  PAUSED,
  SET,
  UNPROVEN,
  type goalInput,
} from "./prompt.js";
import { situationOf } from "./situation.js";
import type { Goal, GoalStore } from "./store.js";
import { readVerdict, type Verdict } from "./verdict.js";

type Paseo = PluginHandlerContext["paseo"];
type Ended = PluginHookPayload<"agent.turn.after">;

const ROW_CHARS = 5_000;

export interface GoalDeps {
  home: string;
  store: GoalStore;
  reviewers: Reviewers;
  reviews: ReviewRuntime;
  notifications: PluginNotifications;
  model(): Promise<string | null>;
  changed(): Promise<void>;
  log(message: string, error: unknown): void;
}

/**
 * The objective of a chat, and the loop that keeps its agent at it. Only the end of a turn that
 * went well moves it on: a failed one is resumed by the accounts or by the user, a stopped one
 * pauses it, and whatever else starts a turn goes first.
 */
export class GoalRuntime {
  private readonly checks = new Map<string, AbortController>();

  constructor(private readonly deps: GoalDeps) {}

  views(): GoalView[] {
    return Object.entries(this.deps.store.goals).map(([agentId, goal]) => ({
      agentId,
      workspaceId: goal.workspaceId,
      id: goal.id,
      objective: goal.objective,
      state: goal.state,
      step: goal.step,
      turns: goal.turns,
      maxTurns: goal.maxTurns,
      reason: goal.reason,
      next: goal.next,
      limited: goal.limited,
    }));
  }

  /** The user's words: they go to the turn at work if one runs, else they start one. */
  async set(paseo: Paseo, agentId: string, objective: string): Promise<void> {
    const found = await paseo.agents.ref(agentId).refresh();
    if (!found) throw new Error("This chat is gone");
    const from = await this.history((store) => endOf(store, agentId)).catch(() => 0);
    await this.start(agentId, found.agent.workspaceId ?? null, objective, from);
    await this.send(paseo, agentId, writeGoalMessage({ kind: "set", objective }));
  }

  async tool(
    { objective, status, reason = "" }: z.output<typeof goalInput>,
    { agent }: Pick<AgentToolContext, "agent">,
  ): Promise<string> {
    if (objective) {
      const from = await this.history((store) => beforeLastRequest(store, agent.id));
      await this.start(agent.id, agent.workspaceId, objective, from);
      return SET;
    }
    const goal = this.goal(agent.id);
    if (!goal) return NONE;
    if (!status) return describe(goal);
    if (status === "paused") {
      await this.pause(agent.id);
      return PAUSED;
    }
    await this.change(agent.id, { declared: { status, reason } });
    return NOTED;
  }

  async pause(agentId: string): Promise<void> {
    if (this.goal(agentId)?.state === "paused") return;
    await this.change(agentId, { state: "paused", limited: false, message: null });
  }

  /** A turn at work goes on with it; a chat at rest is told so. */
  async resume(paseo: Paseo, agentId: string): Promise<void> {
    const goal = this.goal(agentId);
    if (!goal) return;
    const { objective, turns } = goal;
    await this.change(agentId, {
      state: "on",
      step: "working",
      limited: false,
      countedFrom: turns,
      moving: null,
    });
    const situation = await situationOf(paseo, agentId);
    if (!situation) return this.forget(agentId);
    if (situation.held === "working") return;
    // Its question still waits for the user, whose answer starts the next turn.
    if (situation.held === "asking") return this.change(agentId, { step: "asking" });
    await this.send(paseo, agentId, writeGoalMessage({ kind: "resumed", objective }));
  }

  async limit(agentId: string, maxTurns: number | null): Promise<void> {
    const goal = this.goal(agentId);
    if (goal) await this.change(agentId, { maxTurns, countedFrom: goal.turns });
  }

  async forget(agentId: string): Promise<void> {
    this.checks.get(agentId)?.abort();
    goalHost()?.setGoesOn(agentId, false);
    if (!this.goal(agentId)) return;
    delete this.deps.store.goals[agentId];
    await this.deps.changed();
  }

  async turnStarted(agentId: string, turnId: string | null): Promise<void> {
    this.checks.get(agentId)?.abort();
    const goal = this.goal(agentId);
    if (!goal) return;
    if (goal.state === "on") return this.change(agentId, { step: "working", moving: null });
    if (goal.state !== "blocked") return;
    // Their message may give what was missing.
    const { hasUser } = await this.history((store) => readStretch(store, agentId, { turnId }));
    if (hasUser) await this.change(agentId, { state: "on", step: "working" });
  }

  /** False when the goal has no say in what comes after this turn. */
  async turnEnded(paseo: Paseo, { agent, outcome }: Ended): Promise<boolean> {
    const goal = this.goal(agent.id);
    if (goal?.state !== "on") return false;
    if (outcome.kind === "failed") {
      await this.change(agent.id, { step: "failed", reason: outcome.error.message });
      return true;
    }
    if (outcome.kind === "canceled") {
      // A message that takes a turn's place leaves the agent running; a Stop does not.
      const situation = await situationOf(paseo, agent.id);
      if (situation?.held !== "working") await this.pause(agent.id);
      return true;
    }
    await this.change(agent.id, { turns: goal.turns + 1 });
    await this.check(paseo, agent.id);
    return true;
  }

  /** Asks a fresh reviewer whether the goal is met, unless something else comes first. */
  async check(paseo: Paseo, agentId: string): Promise<void> {
    if (this.goal(agentId)?.state !== "on") return;
    this.checks.get(agentId)?.abort();
    const control = new AbortController();
    const { signal } = control;
    this.checks.set(agentId, control);
    try {
      const situation = await situationOf(paseo, agentId);
      if (signal.aborted) return;
      if (!situation) return await this.forget(agentId);
      if (situation.held) return await this.change(agentId, { step: situation.held });
      const verdict = await this.judge(paseo, agentId, situation.background, signal);
      if (!signal.aborted) await this.follow(paseo, agentId, verdict);
    } catch (error) {
      if (error === signal.reason) return;
      this.deps.log("a goal could not be followed", error);
      if (signal.aborted) return;
      const reason = error instanceof Error ? error.message : String(error);
      await this.change(agentId, { step: "failed", reason });
    } finally {
      if (this.checks.get(agentId) === control) this.checks.delete(agentId);
    }
  }

  async daemonStarted(paseo: Paseo): Promise<void> {
    await Promise.all(
      Object.entries(this.deps.store.goals).map(async ([agentId, goal]) => {
        if (goal.reviewerId) await this.deps.reviewers.putAway(paseo, goal.reviewerId);
        await this.change(agentId, { reviewerId: null });
        if (goal.message) return this.deliver(paseo, agentId);
        // A failed turn stays the accounts' or the user's to resume, a taken one the move's.
        if (goal.step !== "failed" && !goal.moving) await this.check(paseo, agentId);
      }),
    );
  }

  /** See `GoalsForSwitch`. */
  async take(paseo: Paseo, agentId: string, given: GoalToTake, moveId: string): Promise<boolean> {
    const situation = await situationOf(paseo, agentId);
    if (!situation) return false;
    const { taken } = this.deps.store;
    const receipt = `${moveId}/${agentId}`;
    const before = this.goal(agentId);
    if (!taken.includes(receipt) && (!before || before.moving === "left")) {
      const { workspaceId = null } = paseo.agents.ref(agentId).current() ?? {};
      const from = await this.history((store) => beforeLastRequest(store, agentId));
      const { objective, state, reason } = given;
      // Written with the goal: neither is ever on the disk alone.
      taken.push(receipt);
      await this.start(agentId, workspaceId, objective, from, {
        state,
        reason,
        turns: before?.turns ?? 0,
        countedFrom: before?.turns ?? 0,
        maxTurns: before?.maxTurns ?? null,
        ...(state === "on" ? { step: "waiting", moving: "taken" } : {}),
      });
    }
    const goal = this.goal(agentId);
    if (goal?.state !== "on" || goal.moving !== "taken") return false;
    if (!situation.held) return true;
    await this.change(agentId, { step: situation.held, moving: null });
    return false;
  }

  async followTaken(paseo: Paseo, agentId: string): Promise<void> {
    if (this.goal(agentId)?.moving !== "taken") return;
    await this.change(agentId, { moving: null });
    await this.check(paseo, agentId);
  }

  async giveBack(agentId: string): Promise<void> {
    await this.change(agentId, { state: "paused", limited: false, message: null, moving: "left" });
  }

  /** What was under way starts over with the daemon. */
  dispose(): void {
    for (const control of this.checks.values()) control.abort();
  }

  private async judge(
    paseo: Paseo,
    agentId: string,
    background: number,
    signal: AbortSignal,
  ): Promise<Verdict> {
    const goal = this.goal(agentId)!;
    const { worked, end, ...read } = await this.history((store) => ({
      ...readChat(store, agentId, goal.readUpTo),
      end: endOf(store, agentId),
    }));
    const idle = worked ? 0 : goal.idle + 1;
    await this.change(agentId, { step: "checking", idle });
    const model = await this.deps.model();
    const { objective, turns } = goal;
    const review = await this.deps.reviewers.review(paseo, {
      agentId,
      models: model ? [model, null] : [null],
      title: "Goal review",
      prompt: judgePrompt({ ...read, objective, turns, idle, background }),
      read: readVerdict,
      again: AGAIN,
      signal,
      onStart: (reviewerId) => void this.change(agentId, { reviewerId }),
      onDelay: (reason) =>
        void this.change(agentId, reason ? { step: "delayed", reason } : { step: "checking" }),
    });
    signal.throwIfAborted();
    const verdict = "result" in review ? review.result : this.wordOfAgent(agentId);
    const waits = verdict.kind === "wait" && background > 0;
    // What it waits for is read with what comes of it.
    await this.change(agentId, {
      reviewerId: null,
      declared: null,
      ...(waits ? {} : { readUpTo: end }),
    });
    if (verdict.kind !== "wait" || waits) return verdict;
    return { kind: "continue", reason: verdict.reason || UNPROVEN, next: NEXT };
  }

  /** No reviewer could tell: what the agent said through the tool stands, else it goes on. */
  private wordOfAgent(agentId: string): Verdict {
    const declared = this.goal(agentId)?.declared;
    if (!declared) return { kind: "continue", reason: UNPROVEN, next: NEXT };
    return { kind: declared.status === "complete" ? "done" : "blocked", reason: declared.reason };
  }

  private async follow(paseo: Paseo, agentId: string, verdict: Verdict): Promise<void> {
    const goal = this.goal(agentId);
    if (!goal) return;
    const { objective, turns, startedAt } = goal;
    switch (verdict.kind) {
      case "paused":
        return this.pause(agentId);
      case "wait":
        return this.change(agentId, { step: "waiting", reason: verdict.reason });
      case "done":
        await this.forget(agentId);
        await this.tell(paseo, agentId, {
          result: "met",
          objective,
          turns,
          reason: verdict.reason,
        });
        return this.deps.reviews.goalMet(paseo, agentId, { objective, from: startedAt });
      case "blocked": {
        const { reason } = verdict;
        await this.change(agentId, { state: "blocked", reason, next: null });
        return this.tell(paseo, agentId, { result: "blocked", objective, turns, reason });
      }
      case "continue": {
        const { reason, next } = verdict;
        if (goal.maxTurns !== null && turns - goal.countedFrom >= goal.maxTurns) {
          await this.change(agentId, { state: "paused", limited: true, reason, next });
          return this.tell(paseo, agentId, { result: "limited", objective, turns, reason });
        }
        await this.change(agentId, { step: "working", reason, next });
        return this.send(
          paseo,
          agentId,
          writeGoalMessage({ kind: "continue", objective, reason, next }),
        );
      }
    }
  }

  /** The end of the work, or a halt only the user can lift: said in the chat, and to the user. */
  private async tell(paseo: Paseo, agentId: string, row: GoalRow): Promise<void> {
    const { log, notifications } = this.deps;
    const handle = paseo.agents.ref(agentId);
    const data = {
      ...row,
      objective: shorten(row.objective, ROW_CHARS),
      reason: shorten(row.reason, ROW_CHARS),
    };
    await handle.timeline.append({
      type: "plugin",
      id: pluginMessageId("goal"),
      ...GOAL_ROW,
      data,
    });
    await goalHost()
      ?.markUnread(agentId)
      // Already unread: it stays so.
      .catch(() => undefined);
    await handle.refresh();
    await notifications
      .send({
        title: handle.current()?.title ?? "Paseo",
        body: row.reason || row.objective,
        open: { type: "agent", agentId },
      })
      .catch((error: unknown) => log("could not notify of a goal", error));
  }

  private async start(
    agentId: string,
    workspaceId: string | null,
    objective: string,
    from: number,
    known: Partial<Goal> = {},
  ): Promise<void> {
    this.checks.get(agentId)?.abort();
    this.deps.store.goals[agentId] = {
      id: randomUUID(),
      workspaceId,
      objective,
      state: "on",
      step: "working",
      turns: 0,
      maxTurns: null,
      countedFrom: 0,
      idle: 0,
      reason: null,
      next: null,
      limited: false,
      startedAt: from,
      readUpTo: from,
      declared: null,
      reviewerId: null,
      message: null,
      moving: null,
      ...known,
    };
    await this.change(agentId, {});
  }

  /** On disk before it leaves, so a stop of the daemon neither loses it nor doubles it. */
  private async send(paseo: Paseo, agentId: string, text: string): Promise<void> {
    await this.change(agentId, { message: { id: pluginMessageId("goal"), text } });
    await this.deliver(paseo, agentId);
  }

  private async deliver(paseo: Paseo, agentId: string): Promise<void> {
    const message = this.goal(agentId)?.message;
    if (!message) return;
    const outgoing = { ...message, agentId };
    try {
      await enqueue(paseo, outgoing);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await this.change(agentId, { step: "failed", reason });
      throw error;
    }
    if (this.goal(agentId)?.message?.id === message.id)
      await this.change(agentId, { message: null });
    await steer(paseo, outgoing).catch((error: unknown) =>
      this.deps.log("a goal waits for the turn to end", error),
    );
  }

  private goal(agentId: string): Goal | undefined {
    return this.deps.store.goals[agentId];
  }

  private async change(agentId: string, patch: Partial<Goal>): Promise<void> {
    const goal = this.goal(agentId);
    if (!goal) return;
    const isSame = Object.entries(patch).every(([key, value]) => goal[key as keyof Goal] === value);
    if (isSame && Object.keys(patch).length > 0) return;
    const next = { ...goal, ...patch };
    this.deps.store.goals[agentId] = next;
    // Whatever takes it off its work ends the check of it too.
    if (next.state !== "on") this.checks.get(agentId)?.abort();
    goalHost()?.setGoesOn(agentId, next.state === "on");
    await this.deps.changed();
  }

  private history<Result>(task: (store: HistoryStore) => Result): Promise<Result> {
    return HistoryStore.with(this.deps.home, task);
  }
}

function describe({ objective, state, reason }: Goal): string {
  const why = reason ? ` ${reason}` : "";
  const status = {
    on: "active until a reviewer confirms it",
    paused: "paused by the user: don't work on it unless they ask",
    blocked: `waiting for the user:${why}`,
  }[state];
  return `Goal (${status}):\n${objective}`;
}
