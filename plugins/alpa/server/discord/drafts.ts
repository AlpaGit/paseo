import type { Draft, DraftAnswer } from "../../shared/discord/contracts.js";
import type { RemoteBridge } from "./remote.js";
import { CALL_TIMEOUT_MS } from "./reply.js";

/** The cards of the chats: they alone hold a draft, so one outlives a restart. */
export interface DraftCards {
  read(agentId: string, id: string): Draft | null;
  write(agentId: string, draft: Draft): Promise<void>;
}

export type DraftOutcome = "done" | "closed" | "gone";

/** The messages agents want to send, from the call to the user's answer. */
export class Drafts {
  /** Written in a turn that still runs, by agent. */
  private readonly fresh = new Map<string, Draft[]>();
  private readonly answering = new Set<string>();

  add(agentId: string, draft: Draft): void {
    this.fresh.set(agentId, [...(this.fresh.get(agentId) ?? []), draft]);
  }

  /** The drafts of the turn that just ended. */
  take(agentId: string): Draft[] {
    const drafts = this.fresh.get(agentId) ?? [];
    this.fresh.delete(agentId);
    return drafts;
  }

  /** Sends what the card holds, never what the caller says it holds, and at most once. */
  async answer(
    input: DraftAnswer & {
      cards: DraftCards;
      findBridge: () => Promise<RemoteBridge | null>;
      allow: () => Promise<void>;
    },
  ): Promise<DraftOutcome> {
    const { agentId, id, answer, cards } = input;
    if (this.answering.has(id)) return "gone";
    this.answering.add(id);
    try {
      const draft = cards.read(agentId, id);
      if (draft?.state !== "waiting") return "gone";
      if (answer === "refuse") {
        await cards.write(agentId, { ...draft, state: "refused" });
        return "done";
      }
      const bridge = await input.findBridge();
      if (!bridge) return "closed";
      if (answer === "always") await input.allow();
      // Written first: after a crash, the card asks to check rather than offers to send again.
      await cards.write(agentId, { ...draft, state: "sending" });
      const isSent = await deliver(bridge, draft, AbortSignal.timeout(CALL_TIMEOUT_MS)).then(
        () => true,
        (error: unknown) => {
          console.warn("[discord] a message was not confirmed", error);
          return false;
        },
      );
      await cards.write(agentId, { ...draft, state: isSent ? "sent" : "unconfirmed" });
      return "done";
    } finally {
      this.answering.delete(id);
    }
  }
}

/** Gives Discord's answer. A long message leaves in parts, so a refusal can follow some of it. */
export function deliver(bridge: RemoteBridge, draft: Draft, signal: AbortSignal): Promise<string> {
  const { channelId, content, replyTo } = draft;
  const reply = replyTo ? { reply_to: replyTo } : {};
  return bridge.ask({ action: "send", channel_id: channelId, content, ...reply }, signal);
}
