import type { PluginHandlerContext } from "@getpaseo/plugin/server";

type Paseo = PluginHandlerContext["paseo"];

let asks: (agentId: string) => boolean = () => false;
const listeners = new Set<(paseo: Paseo, agentId: string) => void>();

/** Whether the agent asked something it waits for before it acts: nothing may push it on. */
export function isAsking(agentId: string): boolean {
  return asks(agentId);
}

/** Runs when the user closes such a question without a word: no answer comes to start a turn. */
export function onQuestionClosed(listener: (paseo: Paseo, agentId: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function answerIsAsking(answer: typeof asks): void {
  asks = answer;
}

export function questionClosed(paseo: Paseo, agentId: string): void {
  for (const listener of listeners) listener(paseo, agentId);
}
