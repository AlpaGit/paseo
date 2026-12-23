import { z } from "zod";
import type { Answer, Question } from "../../shared/decisions/contracts.js";
import { answerWords, recommendedAnswer } from "../../shared/decisions/questions.js";

/** What agents read of questions, in English like every prompt of Paseo. */

export const ASK_DESCRIPTION =
  "Ask the user to decide, as questions with choices, instead of listing decisions in your reply: each one shows as a card the user answers in one click, or in their own words. Never ask what you can decide yourself. Recommend clearly: mark one choice recommended (several for a question that takes several). A question blocks only for an action that reaches outside or can't be undone (publish, delete remotely, spend, force-push): don't take that action until its answer comes. For any other, apply your recommendation, say so in your reply, and go on. This returns at once; the answers come later in one message of the user's. Pass next to say what you will do next: the user starts it in one click.";

export const askInput = z.object({
  questions: z
    .array(
      z.object({
        question: z.string().trim().min(1).max(500).describe("The question, in one line."),
        context: z
          .string()
          .trim()
          .max(1000)
          .optional()
          .describe("What the user needs to know to answer, in two lines at most."),
        options: z
          .array(
            z.object({
              label: z.string().trim().min(1).max(200).describe("The choice, in a few words."),
              detail: z
                .string()
                .trim()
                .max(300)
                .optional()
                .describe("What it means or implies, in a line."),
              recommended: z.boolean().optional(),
            }),
          )
          .max(12)
          .optional()
          .describe(
            "The choices, your recommended one first; none for an answer in the user's own words.",
          ),
        multiple: z.boolean().optional().describe("Several choices may be taken together."),
        blocks: z
          .boolean()
          .optional()
          .describe("You wait for its answer before the action that depends on it."),
      }),
    )
    .max(10)
    .optional(),
  next: z.string().trim().max(300).optional().describe("What you will do next, in a few words."),
});
type AskInput = z.infer<typeof askInput>;

export const NOTHING_ASKED =
  "Nothing asked: pass questions (each with its question, and its options), or next.";

/** The questions of a call, as the cards show them. */
export function readQuestions(input: AskInput): Question[] {
  return (input.questions ?? []).map((asked) => {
    const options = asked.options ?? [];
    return arrange({
      text: oneLine(asked.question),
      context: asked.context ?? "",
      choices: options.map((option) => ({
        label: option.label,
        detail: option.detail ?? "",
        recommended: option.recommended === true,
      })),
      multiple: asked.multiple === true,
      blocks: asked.blocks === true,
    }).question;
  });
}

/**
 * Recommended choices first, and one at most where only one can be picked. `order` holds the place
 * each choice had.
 */
export function arrange(question: Question): { question: Question; order: number[] } {
  const multiple = question.multiple && question.choices.length > 1;
  const only = question.choices.findIndex((choice) => choice.recommended);
  const choices = question.choices.map((choice, place) => ({
    place,
    choice: { ...choice, recommended: multiple ? choice.recommended : place === only },
  }));
  const sorted = [
    ...choices.filter(({ choice }) => choice.recommended),
    ...choices.filter(({ choice }) => !choice.recommended),
  ];
  return {
    question: { ...question, multiple, choices: sorted.map(({ choice }) => choice) },
    order: sorted.map(({ place }) => place),
  };
}

/** The tool's result: what each question got, or what the agent does meanwhile. */
export function askResult(
  questions: readonly Question[],
  taken: readonly (Answer | null)[],
  next: boolean,
): string {
  const lines = questions.map((question, index) => {
    const answer = taken[index];
    return `${index + 1}. "${question.text}": ${answer ? decided(question, answer) : meanwhile(question)}`;
  });
  if (next) lines.push("Your next step shows to the user, who can start it in one click.");
  return lines.join("\n");
}

function decided(question: Question, answer: Answer): string {
  return `decided: ${answerWords(question, answer)}. The user lets your recommendations stand on their own; go on with it.`;
}

function meanwhile(question: Question): string {
  if (question.blocks)
    return "waits for the user's answer. Don't take the action that depends on it; their answer comes as a message. Meanwhile, go on with what does not depend on it, or end your turn saying what you did.";
  const recommended = recommendedAnswer(question);
  if (recommended)
    return `not answered yet. Apply your recommendation (${answerWords(question, recommended)}), say so in your reply, and go on; the user's answer comes later as a message.`;
  return "not answered yet. Go on with what does not depend on it; the user's answer comes later as a message.";
}

export interface GivenAnswer {
  question: Question;
  answer: Answer;
  /** The answer the agent was told before, which this one replaces. */
  replaces?: string;
}

/** The user's message with their answers: one paragraph per question. */
export function answersMessage(given: readonly GivenAnswer[]): string {
  const paragraphs = given.map(({ question, answer, replaces }, index) => {
    const words = answerWords(question, answer);
    const said =
      answer.kind === "own"
        ? `In my own words: ${words.replace(/\n\s*\n/g, "\n")}`
        : oneLine(words);
    const change = replaces === undefined ? "" : ` (my answer changes: it was ${replaces})`;
    return `${index + 1}. ${question.text}\n${said}${change}`;
  });
  return `Answers to your questions:\n\n${paragraphs.join("\n\n")}`;
}

export function nextMessage(next: string): string {
  return `Go on with your next step: ${next}`;
}

function oneLine(text: string): string {
  return text.replace(/\s*\n\s*/g, " ");
}
