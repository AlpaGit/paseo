import type { PluginHandlerContext, PluginHookPayload } from "@getpaseo/plugin/server";
import {
  REVIEW_KEY,
  REVIEW_ROW,
  type ReviewRow,
  type ReviewView,
} from "../../shared/review/contracts.js";
import { writeReport } from "../../shared/review/report.js";
import { enqueue } from "../decisions/delivery.js";
import { situationOf } from "../goal/situation.js";
import type { GoalStore, PendingReview } from "../goal/store.js";
import { HistoryStore } from "../history/store.js";
import { pluginMessageId } from "../message-origin.js";
import { readStretch } from "./reading.js";
import type { Reviewers } from "./reviewer.js";
import { shorten } from "./text.js";
import { countFindings, didWork, reviewPrompt } from "./work.js";

type Paseo = PluginHandlerContext["paseo"];
type Ended = PluginHookPayload<"agent.turn.after">;

/** Under the 64 KiB Paseo takes in a line of the chat, whatever the characters. */
const ROW_CHARS = 10_000;

export interface ReviewDeps {
  home: string;
  store: GoalStore;
  reviewers: Reviewers;
  settings(): Promise<{ model: string | null; rounds: number }>;
  changed(): Promise<void>;
  log(message: string, error: unknown): void;
}

/** After a turn that did work, in the chats where the user wants it: a fresh agent reads it. */
export class ReviewRuntime {
  private readonly running = new Map<string, { control: AbortController; delay: string | null }>();

  constructor(private readonly deps: ReviewDeps) {}

  views(): ReviewView[] {
    return [...this.running].map(([agentId, { delay }]) => ({ agentId, delay }));
  }

  /** A new turn takes the work on: its end is what gets read. */
  turnStarted(agentId: string): void {
    this.running.get(agentId)?.control.abort();
  }

  async turnEnded(paseo: Paseo, { agent, turnId, outcome }: Ended): Promise<void> {
    if (agent.metadata[REVIEW_KEY] !== true || outcome.kind === "canceled")
      return this.forget(agent.id);
    const { review, work } = await this.toReview(agent.id, turnId);
    const { rounds } = await this.deps.settings();
    const situation = await situationOf(paseo, agent.id);
    if (review.rounds >= rounds || !situation) return this.forget(agent.id);
    // Cut by a failure, or followed at once by another turn: one review reads it all, later.
    if (outcome.kind === "failed") return this.keep(agent.id, review);
    if (situation.held === "planning" || !didWork(work)) return this.forget(agent.id);
    if (situation.held === "working") return this.keep(agent.id, review);
    await this.keep(agent.id, review);
    await this.review(paseo, agent.id);
  }

  /** What the turn did, with what an earlier one left to read. */
  private async toReview(agentId: string, turnId: string | null) {
    const pending = this.deps.store.reviews[agentId];
    const due = pending?.state === "due" ? pending : null;
    const stretch = await this.read(agentId, due ? { from: due.from } : { turnId });
    const { from, work, answersReview } = stretch;
    // Only the answer to a review counts as one more round of the same request.
    const before = due ?? (answersReview ? pending : null);
    return { review: blank({ from, rounds: before?.rounds ?? 0, goal: due?.goal ?? null }), work };
  }

  /** The work of every turn of a goal, once: none was read while it was at work. */
  async goalMet(paseo: Paseo, agentId: string, goal: { objective: string; from: number }) {
    const found = await paseo.agents.ref(agentId).refresh();
    if (found?.agent.metadata?.[REVIEW_KEY] !== true) return;
    const { work } = await this.read(agentId, goal);
    if (!didWork(work)) return;
    await this.keep(agentId, blank({ from: goal.from, rounds: 0, goal: goal.objective }));
    await this.review(paseo, agentId);
  }

  async daemonStarted(paseo: Paseo): Promise<void> {
    await Promise.all(
      Object.entries(this.deps.store.reviews).map(async ([agentId, review]) => {
        if (review.reviewerId) await this.deps.reviewers.putAway(paseo, review.reviewerId);
        if (review.message) return this.deliver(paseo, agentId);
        const situation = await situationOf(paseo, agentId);
        if (!situation) return this.forget(agentId);
        if (review.state === "due" && situation.held !== "working")
          await this.review(paseo, agentId);
      }),
    );
  }

  dispose(): void {
    for (const { control } of this.running.values()) control.abort();
  }

  async forget(agentId: string): Promise<void> {
    this.running.get(agentId)?.control.abort();
    if (!this.deps.store.reviews[agentId]) return;
    delete this.deps.store.reviews[agentId];
    await this.deps.changed();
  }

  private async review(paseo: Paseo, agentId: string): Promise<void> {
    const { store, reviewers, changed, log } = this.deps;
    const pending = store.reviews[agentId];
    if (!pending) return;
    this.running.get(agentId)?.control.abort();
    const run = { control: new AbortController(), delay: null as string | null };
    const { signal } = run.control;
    this.running.set(agentId, run);
    try {
      await changed();
      const [{ work }, { model }] = await Promise.all([
        this.read(agentId, pending),
        this.deps.settings(),
      ]);
      const review = await reviewers.review(paseo, {
        agentId,
        models: model ? [model, null] : [null],
        title: "Review",
        prompt: reviewPrompt(work, pending.goal),
        read: (reply) => reply.trim() || null,
        again: 'Give your review: the numbered list of findings, or "No findings."',
        signal,
        onStart: (reviewerId) => void this.change(agentId, { reviewerId }),
        onDelay: (reason) => {
          run.delay = reason;
          void changed();
        },
      });
      signal.throwIfAborted();
      if ("failure" in review) {
        await this.say(paseo, agentId, { result: "failed", model: "", text: review.failure });
        return await this.forget(agentId);
      }
      const { result: text, model: name } = review;
      const findings = countFindings(text);
      if (findings === 0) {
        await this.say(paseo, agentId, { result: "clean", model: name, text });
        return await this.forget(agentId);
      }
      await this.change(agentId, {
        state: "told",
        rounds: pending.rounds + 1,
        reviewerId: null,
        message: {
          id: pluginMessageId("review"),
          text: writeReport({ model: name, findings, text }),
        },
      });
      await this.deliver(paseo, agentId);
    } catch (error) {
      if (!signal.aborted) log("a review did not end", error);
    } finally {
      if (this.running.get(agentId) === run) this.running.delete(agentId);
      await changed();
    }
  }

  private async deliver(paseo: Paseo, agentId: string): Promise<void> {
    const message = this.deps.store.reviews[agentId]?.message;
    if (!message) return;
    await enqueue(paseo, { ...message, agentId });
    await this.change(agentId, { message: null });
  }

  private read(agentId: string, since: { from: number } | { turnId: string | null }) {
    return HistoryStore.with(this.deps.home, (store) => readStretch(store, agentId, since));
  }

  private async say(paseo: Paseo, agentId: string, data: ReviewRow): Promise<void> {
    const row = { ...data, text: shorten(data.text, ROW_CHARS) };
    await paseo.agents
      .ref(agentId)
      .timeline.append({ type: "plugin", id: pluginMessageId("review"), ...REVIEW_ROW, data: row });
  }

  private async keep(agentId: string, review: PendingReview): Promise<void> {
    this.deps.store.reviews[agentId] = review;
    await this.deps.changed();
  }

  private async change(agentId: string, patch: Partial<PendingReview>): Promise<void> {
    const review = this.deps.store.reviews[agentId];
    if (review) await this.keep(agentId, { ...review, ...patch });
  }
}

function blank(review: Pick<PendingReview, "from" | "rounds" | "goal">): PendingReview {
  return { ...review, state: "due", reviewerId: null, message: null };
}
