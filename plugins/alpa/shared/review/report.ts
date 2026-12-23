export interface ReviewReport {
  model: string;
  /** Null when the reviewer did not number them. */
  findings: number | null;
  text: string;
}

const HEAD =
  /^\[Review\] (.+) reviewed your work(?:, (\d+) findings?)?\. Fix or contest [^\n]*\n\n/;

/** What the agent reads of a review. The app shows it as a line that opens. */
export function writeReport({ model, findings, text }: ReviewReport): string {
  const plural = findings === 1 ? "" : "s";
  const count = findings === null ? "" : `, ${findings} finding${plural}`;
  return `[Review] ${model} reviewed your work${count}. Fix or contest each finding in this turn:\n\n${text}`;
}

export function readReport(message: string): ReviewReport | null {
  const head = HEAD.exec(message);
  if (!head) return null;
  return {
    model: head[1]!,
    findings: head[2] === undefined ? null : Number(head[2]),
    text: message.slice(head[0].length),
  };
}
