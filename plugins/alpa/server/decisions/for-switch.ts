import type { Question } from "../../shared/decisions/contracts.js";

export interface QuestionsToTake {
  /** Fixed for one call of `ask`: known again after a crash. */
  id: string;
  askedAt: number;
  questions: readonly Question[];
}

/** What the move from a1pa (`server/import`) asks of this folder. */
export interface DecisionsForSwitch {
  /**
   * Shows questions a1pa left without an answer as if the agent had just asked them, with no
   * notification and no automatic decision. Resolved once they are on the disk. A set taken before
   * is left alone, answered or closed since or not.
   */
  takeQuestions(agentId: string, workspaceId: string | null, set: QuestionsToTake): Promise<void>;
}

let current: DecisionsForSwitch | null = null;

export function provideForSwitch(decisions: DecisionsForSwitch): () => void {
  current = decisions;
  return () => {
    if (current === decisions) current = null;
  };
}

export const takeQuestions: DecisionsForSwitch["takeQuestions"] = (...input) => {
  if (!current) throw new Error("The decisions are not ready yet");
  return current.takeQuestions(...input);
};
