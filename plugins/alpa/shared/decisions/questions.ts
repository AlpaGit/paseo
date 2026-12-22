import type { Answer, Question } from "./contracts.js";

/** The answer the agent recommends, or null when it recommends none. */
export function recommendedAnswer(question: Question): Answer | null {
  const choices = question.choices.flatMap((choice, index) => (choice.recommended ? [index] : []));
  return choices.length > 0 ? { kind: "picked", choices } : null;
}

/** An answer in words, as the agent and the reader see it. */
export function answerWords(question: Question, answer: Answer): string {
  if (answer.kind === "own") return answer.text;
  return answer.choices.map((index) => question.choices[index]?.label ?? "").join(", ");
}

export function answerFits(question: Question, answer: Answer): boolean {
  if (answer.kind === "own") return true;
  if (!question.multiple && answer.choices.length > 1) return false;
  return answer.choices.every((index) => index < question.choices.length);
}
