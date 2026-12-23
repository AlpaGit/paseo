import { randomUUID } from "node:crypto";
import type { PluginHandlerContext, PluginHookPayload } from "@getpaseo/plugin/server";
import { accountKind } from "../../shared/accounts/names.js";
import { passingCause } from "../accounts/failures.js";
import { isLimitMessage } from "../accounts/limits.js";
import { pluginMessageId } from "../message-origin.js";

type Paseo = PluginHandlerContext["paseo"];
type Ended = PluginHookPayload<"agent.turn.after">;
type Outcome = { reply: string } | { failure: string };

/** Replies one reviewer may give before the next is asked. */
const TRIES = 3;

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

  constructor(private readonly log: (message: string, error: unknown) => void) {}

  /** Null when no reviewer could give an answer. Throws once `signal` aborts. */
  async review<Result>(
    paseo: Paseo,
    request: ReviewRequest<Result>,
  ): Promise<Review<Result> | { failure: string }> {
    let failure = "";
    for (const model of request.models) {
      request.signal.throwIfAborted();
      const outcome = await this.ask(paseo, request, model);
      if ("result" in outcome) return outcome;
      ({ failure } = outcome);
      this.log(`a reviewer on ${model ?? "the chat's model"} gave no answer`, failure);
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
    let answered = this.nextOutcome(id, request);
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
        answered = this.nextOutcome(id, request);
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
      .catch((error: unknown) => this.log("could not put a reviewer away", error));
  }

  private nextOutcome(
    id: string,
    { signal, onDelay }: Pick<ReviewRequest<unknown>, "signal" | "onDelay">,
  ): Promise<Outcome> {
    const outcome = new Promise<Outcome>((resolve, reject) => {
      let delayed = false;
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      this.waiting.set(id, (event) => {
        if ("delay" in event) {
          delayed = true;
          return onDelay(event.delay);
        }
        if (delayed) onDelay(null);
        resolve(event);
      });
    });
    // Its creation may fail first, and then nobody awaits it.
    outcome.catch(() => undefined);
    return outcome;
  }
}

/** The accounts ask such a turn again by themselves: the reviewer's answer only comes later. */
function isResumed(provider: string, error: { message: string; code?: string }): boolean {
  const kind = accountKind(provider);
  if (!kind) return false;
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
