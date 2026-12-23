import { randomUUID } from "node:crypto";
import type { PluginHandlerContext, PluginHookPayload } from "@getpaseo/plugin/server";
import { accountKind } from "../../shared/accounts/names.js";
import { passingCause } from "../accounts/failures.js";
import { isLimitMessage } from "../accounts/limits.js";
import { pluginMessageId } from "../message-origin.js";

type Paseo = PluginHandlerContext["paseo"];
type Ended = PluginHookPayload<"agent.turn.after">;
type Outcome = { reply: string } | { failure: string };
/** The turns the accounts resume, by agent: from `until` on, or already resumed when unbounded. */
type Waits = Readonly<Record<string, { until: number }>>;

/** Replies one reviewer may give before the next is asked. */
const TRIES = 3;
/** After a failed turn, the accounts may read the usage before they say when they resume it. */
const DECIDED_MS = 30_000;
/** From the hour they gave to the turn it starts. */
const LATE_MS = 60_000;
/** Longer than this, the next model answers sooner. */
const PATIENCE_MS = 10 * 60_000;
/** Longer timers fire at once in Node. */
const LONGEST_MS = 2 ** 31 - 1;

export interface ReviewRequest<Result> {
  /** The chat it is for, whose login it runs on. */
  agentId: string;
  /** What to run it on, best first; null is the chat's own model. */
  models: readonly (string | null)[];
  title: string;
  prompt: string;
  /** Null for a reply that is not what was asked: `again` is then said to the same reviewer. */
  read(reply: string): Result | null;
  again: string;
  signal: AbortSignal;
  /** Its id, to put it away if the daemon stops before it answers. */
  onStart(reviewerId: string): void;
  /** It waits for a limit or a failure to pass; null once it goes on. */
  onDelay(reason: string | null): void;
}

export interface Review<Result> {
  result: Result;
  /** The model's name as its provider gives it. */
  model: string;
}

/**
 * Fresh agents that read another's work, one per review: hidden, never reviewed themselves, put
 * away once they answered. Nothing polls them: Paseo says when their turn ends.
 */
export class Reviewers {
  private readonly waiting = new Map<string, (outcome: Outcome | { delay: string }) => void>();

  constructor(
    private readonly deps: {
      waits(): Promise<Waits>;
      log(message: string, error: unknown): void;
    },
  ) {}

  /** Null when no reviewer could give an answer. Throws once `signal` aborts. */
  async review<Result>(
    paseo: Paseo,
    request: ReviewRequest<Result>,
  ): Promise<Review<Result> | { failure: string }> {
    let failure = "";
    for (const [index, model] of request.models.entries()) {
      request.signal.throwIfAborted();
      const outcome = await this.ask(paseo, request, model, index === request.models.length - 1);
      if ("result" in outcome) return outcome;
      ({ failure } = outcome);
      this.deps.log(`a reviewer on ${model ?? "the chat's model"} gave no answer`, failure);
    }
    return { failure };
  }

  /** The end of a reviewer's turn; false for any other agent. */
  turnEnded(paseo: Paseo, { agent, outcome }: Ended): boolean {
    const answer = this.waiting.get(agent.id);
    if (!answer) return false;
    if (outcome.kind === "completed")
      lastReply(paseo, agent.id).then(
        (reply) => answer({ reply }),
        (error: unknown) => answer({ failure: String(error) }),
      );
    else if (outcome.kind === "canceled") answer({ failure: "It was stopped." });
    else if (isResumed(agent.provider, outcome.error)) answer({ delay: outcome.error.message });
    else answer({ failure: outcome.error.message });
    return true;
  }

  archived(agentId: string): void {
    this.waiting.get(agentId)?.({ failure: "It was put away." });
  }

  private async ask<Result>(
    paseo: Paseo,
    request: ReviewRequest<Result>,
    choice: string | null,
    isLast: boolean,
  ): Promise<Review<Result> | { failure: string }> {
    const chat = paseo.agents.ref(request.agentId);
    const found = await chat.refresh();
    if (!found) return { failure: "The chat is gone." };
    const { provider, model, cwd, workspaceId, currentModeId } = found.agent;
    const own = model ? `${provider}/${model}` : null;
    const target = choice ?? own;
    if (!target) return { failure: "The chat's model is not known." };
    const id = randomUUID();
    const isOwnProvider = target.slice(0, target.indexOf("/")) === provider;
    let answered = this.nextOutcome(paseo, id, request, isLast);
    request.onStart(id);
    try {
      const options = {
        agentId: id,
        config: {
          provider: target,
          ...(isOwnProvider && currentModeId ? { modeId: currentModeId } : {}),
          // Nobody sees what it would ask.
          toolPolicy: { preapproved: [], unmatched: "deny" as const },
        },
        parent: request.agentId,
        background: true,
        title: request.title,
        prompt: request.prompt,
      };
      const reviewer = await (workspaceId
        ? paseo.workspaces.ref(workspaceId).agents.create(options)
        : paseo.agents.create({ ...options, cwd }));
      for (let attempt = 1; ; attempt++) {
        const outcome = await answered;
        if ("failure" in outcome) return outcome;
        const result = request.read(outcome.reply);
        if (result !== null) return { result, model: await nameOf(paseo, target) };
        if (attempt === TRIES) return { failure: "Its replies could not be read." };
        answered = this.nextOutcome(paseo, id, request, isLast);
        await reviewer.send(request.again, { messageId: pluginMessageId("review") });
      }
    } catch (error) {
      request.signal.throwIfAborted();
      return { failure: error instanceof Error ? error.message : String(error) };
    } finally {
      this.waiting.delete(id);
      await this.putAway(paseo, id);
    }
  }

  async putAway(paseo: Paseo, reviewerId: string): Promise<void> {
    await paseo.agents
      .ref(reviewerId)
      .archive()
      .catch((error: unknown) => this.deps.log("could not put a reviewer away", error));
  }

  private nextOutcome(
    paseo: Paseo,
    id: string,
    { signal, onDelay }: Pick<ReviewRequest<unknown>, "signal" | "onDelay">,
    isLast: boolean,
  ): Promise<Outcome> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = new Promise<Outcome>((resolve, reject) => {
      let isDelayed = false;
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      this.waiting.set(id, (event) => {
        clearTimeout(timer);
        timer = undefined;
        if (!("delay" in event)) {
          if (isDelayed) onDelay(null);
          return resolve(event);
        }
        isDelayed = true;
        onDelay(event.delay);
        const answer = this.waiting.get(id);
        const look = async () => {
          const mine = timer;
          const wait = await this.waitOf(paseo, id, isLast);
          // Its turn ended meanwhile, and said more.
          if (timer !== mine || signal.aborted) return;
          if (wait === "none") answer?.({ failure: event.delay });
          else if (wait !== "resumed") timer = setTimeout(onTime, wait);
        };
        const onTime = () =>
          void look().catch((error: unknown) => answer?.({ failure: String(error) }));
        timer = setTimeout(onTime, DECIDED_MS);
      });
    });
    // Its creation may fail first, and then nobody awaits it.
    outcome.catch(() => undefined).finally(() => clearTimeout(timer));
    return outcome;
  }

  /** When to look again at a turn the accounts resume; `none` when no answer comes in time. */
  private async waitOf(
    paseo: Paseo,
    id: string,
    isLast: boolean,
  ): Promise<number | "none" | "resumed"> {
    const wait = (await this.deps.waits())[id];
    if (!wait) {
      const found = await paseo.agents.ref(id).refresh();
      return found?.agent.status === "running" ? "resumed" : "none";
    }
    if (wait.until === Number.MAX_SAFE_INTEGER) return "resumed";
    const left = Math.max(0, wait.until - Date.now());
    if (!isLast && left > PATIENCE_MS) return "none";
    return Math.min(left + LATE_MS, LONGEST_MS);
  }
}

/**
 * Whether the accounts may ask such a turn again by themselves. They read the usage to settle a
 * `rate_limit`: `waitOf` learns what they decided.
 */
function isResumed(provider: string, error: { message: string; code?: string }): boolean {
  const kind = accountKind(provider);
  if (!kind) return false;
  if (error.code === "usageLimitExceeded" || error.code === "rate_limit") return true;
  return isLimitMessage(kind, error.message) || passingCause(error) !== null;
}

async function lastReply(paseo: Paseo, agentId: string): Promise<string> {
  const { entries } = await paseo.agents
    .ref(agentId)
    .timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
  const last = entries.findLast(({ item }) => item.type === "assistant_message");
  return last?.item.type === "assistant_message" ? last.item.text : "";
}

async function nameOf(paseo: Paseo, target: string): Promise<string> {
  const slash = target.indexOf("/");
  const id = target.slice(slash + 1);
  const { entries } = await paseo.providers.snapshot();
  const provider = entries.find((entry) => entry.provider === target.slice(0, slash));
  return provider?.models?.find((model) => model.id === id)?.label ?? id;
}
