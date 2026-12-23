import type { Answer, Question } from "../../shared/decisions/contracts.js";

export { answersText } from "./runtime.js";

export interface QuestionToTake {
  question: Question;
  /** Given in a1pa. Its choices are places in the question's, in the order given here. */
  answer: Answer | null;
  /** The agent read that answer already: it shows, and is not sent again. */
  told: boolean;
  /** The answer the agent read before the user changed it: the new one says what it replaces. */
  was: string | null;
}

export interface QuestionsToTake {
  /** Fixed for one call of `ask` and one move: known again after a crash. */
  id: string;
  askedAt: number;
  /** What the agent said it would do next. */
  next: string | null;
  /** The whole call, answered or not: its answers leave together, with the last one. */
  questions: readonly QuestionToTake[];
}

/** What the move from a1pa (`server/import`) asks of this folder. */
export interface DecisionsForSwitch {
  /**
   * Shows questions a1pa left without an answer as if the agent had just asked them, with no
   * notification and no automatic decision. Resolved once they are on the disk. A set taken before
   * is left alone, answered or closed since or not. One with no question left to answer is refused:
   * `answersText` says what its agent has to read.
   */
  takeQuestions(agentId: string, workspaceId: string | null, set: QuestionsToTake): Promise<void>;
  /** Back to a1pa, which has these questions: they leave here. Those asked here stay. */
  giveBackQuestions(agentIds: readonly string[]): Promise<void>;
}

let current: DecisionsForSwitch | null = null;

export function provideForSwitch(decisions: DecisionsForSwitch): () => void {
  current = decisions;
  return () => {
    if (current === decisions) current = null;
  };
}

function ready(): DecisionsForSwitch {
  if (!current) throw new Error("The decisions are not ready yet");
  return current;
}

export const takeQuestions: DecisionsForSwitch["takeQuestions"] = (...input) =>
  ready().takeQuestions(...input);
export const giveBackQuestions: DecisionsForSwitch["giveBackQuestions"] = (...input) =>
  ready().giveBackQuestions(...input);
