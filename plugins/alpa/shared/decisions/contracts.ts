import { defineRpc, defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

/** Agent metadata: this chat's own choice about automatic decisions. Absent follows the setting. */
export const AUTO_KEY = "alpa.decisions.auto";

export const choiceSchema = z.object({
  label: z.string(),
  detail: z.string(),
  recommended: z.boolean(),
});
export type Choice = z.infer<typeof choiceSchema>;

export const questionSchema = z.object({
  text: z.string(),
  context: z.string(),
  choices: z.array(choiceSchema),
  multiple: z.boolean(),
  /** The agent waits for the answer before an action that reaches outside or can't be undone. */
  blocks: z.boolean(),
});
export type Question = z.infer<typeof questionSchema>;

export const answerSchema = z.discriminatedUnion("kind", [
  /** Indexes in the question's choices. */
  z.object({ kind: z.literal("picked"), choices: z.array(z.number().int().min(0)).min(1) }),
  z.object({ kind: z.literal("own"), text: z.string().trim().min(1).max(20_000) }),
]);
export type Answer = z.infer<typeof answerSchema>;

export const AUTO_ROW = { kind: "decision-auto", version: 1 } as const;

/** What a turn decided without the user, kept whole in the chat so it can be changed at any time. */
export const autoRowSchema = z.object({
  id: z.string(),
  decisions: z.array(
    z.object({
      question: questionSchema,
      answer: answerSchema,
      /** How many times the user replaced the answer; 0 is the automatic one. */
      revision: z.number().int(),
    }),
  ),
});
export type AutoRow = z.infer<typeof autoRowSchema>;

/** The questions of one call of `ask` that still wait. `id` and `index` name one of them. */
export const pendingSetSchema = z.object({
  id: z.string(),
  askedAt: z.number(),
  open: z.array(z.object({ index: z.number(), question: questionSchema })),
  /** Those of this set that have an answer: it leaves with the last one. */
  given: z.array(z.object({ question: questionSchema, answer: answerSchema })),
  next: z.string().nullable(),
});
export type PendingSet = z.infer<typeof pendingSetSchema>;

export const chatDecisionsSchema = z.object({
  agentId: z.string(),
  workspaceId: z.string().nullable(),
  sets: z.array(pendingSetSchema),
  /** Taken in the running turn; its end writes them in the chat. */
  automatic: z.array(autoRowSchema),
  /** Answers the host could not hand to the agent yet. */
  unsent: z.boolean(),
});
export type ChatDecisions = z.infer<typeof chatDecisionsSchema>;

/** Every chat with something pending, whole at each change: a handful of questions at most. */
export const followDecisions = defineSubscription({
  name: "decisions.follow",
  input: z.object({}),
  event: z.object({ auto: z.boolean(), chats: z.array(chatDecisionsSchema) }),
});
export type DecisionsState = z.infer<typeof followDecisions.event>;

const target = { agentId: z.string(), setId: z.string() };

export const answerQuestion = defineRpc({
  name: "decisions.answer",
  input: z.object({ ...target, index: z.number().int(), answer: answerSchema }),
  output: z.object({}),
});

/** Closes a question without telling the agent. */
export const dismissQuestion = defineRpc({
  name: "decisions.dismiss",
  input: z.object({ ...target, index: z.number().int() }),
  output: z.object({}),
});

/** Takes every recommendation of the sets the user saw. */
export const acceptRecommended = defineRpc({
  name: "decisions.accept",
  input: z.object({ agentId: z.string(), setIds: z.array(z.string()) }),
  output: z.object({}),
});

export const startNext = defineRpc({
  name: "decisions.next",
  input: z.object(target),
  output: z.object({}),
});

export const setChatAuto = defineRpc({
  name: "decisions.auto",
  input: z.object({ agentId: z.string(), on: z.boolean() }),
  output: z.object({}),
});

export const retryDelivery = defineRpc({
  name: "decisions.retry",
  input: z.object({ agentId: z.string() }),
  output: z.object({}),
});

export const decisionsSettings = defineSettings({
  id: "decisions",
  scope: "host",
  version: 1,
  schema: z.object({ auto: z.boolean().default(false) }),
});

export const changeDecision = defineRpc({
  name: "decisions.change",
  input: z.object({
    agentId: z.string(),
    rowId: z.string(),
    index: z.number().int(),
    /** The revision the user saw: a change made elsewhere since is not overwritten. */
    revision: z.number().int(),
    answer: answerSchema,
  }),
  output: z.object({ changed: z.boolean() }),
});
