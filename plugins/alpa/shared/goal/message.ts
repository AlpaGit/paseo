export type GoalMessage =
  | { kind: "set" | "resumed"; objective: string }
  | { kind: "continue"; objective: string; reason: string; next: string };

const RULES =
  'This goal is active until a reviewer confirms it. Work toward all of it; never settle for a smaller result. The reviewer trusts only evidence shown in this chat (command output, tests, files): verify the current state and show it. Call the goal tool with status "complete" once every requirement is proven, "blocked" only if you need the user. Without that tool, say it plainly.';

const HEADS = {
  set: "[Goal] Set by the user.",
  resumed: "[Goal] Resumed by the user.",
} as const;

/** What the agent reads. It carries the whole objective: a compaction may have dropped it. */
export function writeGoalMessage(message: GoalMessage): string {
  const head =
    message.kind === "continue"
      ? `[Goal] Not met yet: ${message.reason}\nNext step: ${message.next}`
      : HEADS[message.kind];
  return `${head}\n\n<objective>\n${message.objective}\n</objective>\n\n${RULES}`;
}

const MESSAGE = /^\[Goal\] ([\s\S]*?)\n\n<objective>\n([\s\S]*)\n<\/objective>\n\n/;
const CONTINUE = /^Not met yet: ([\s\S]*)\nNext step: ([\s\S]*)$/;

/** Null for any other text. The app shows a line instead of what is written for the agent. */
export function readGoalMessage(text: string): GoalMessage | null {
  const found = MESSAGE.exec(text);
  if (!found) return null;
  const [, head, objective] = found as unknown as [string, string, string];
  if (HEADS.set.endsWith(` ${head}`)) return { kind: "set", objective };
  if (HEADS.resumed.endsWith(` ${head}`)) return { kind: "resumed", objective };
  const more = CONTINUE.exec(head);
  return more ? { kind: "continue", objective, reason: more[1]!, next: more[2]! } : null;
}
