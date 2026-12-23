export const SIZES = ["auto", "1024x1024", "1536x1024", "1024x1536"] as const;
export type Size = (typeof SIZES)[number];

export interface ImageRequest {
  prompt: string;
  size: Size;
  /** Images to start from. */
  start: readonly { file: string; format: string }[];
  /** Nothing behind the subject. */
  transparent: boolean;
}

/**
 * `limit`: this account makes none before `until`. `refused`: the content, which another account
 * would refuse too. `passing`: worth asking again. `unable`: not on this account.
 */
export type Outcome =
  | { kind: "made"; bytes: Uint8Array }
  | { kind: "limit"; until: number | null }
  | { kind: "refused" | "passing" | "unable"; why: string };

const LONGEST_WHY = 600;

/** The words of a provider that refuses what is asked, not the account that asks it. */
export function isAboutContent(why: string): boolean {
  return /safety|moderation|content[ _]policy|policy violation|prohibited use/i.test(why);
}

export function clip(text: string): string {
  return text.length > LONGEST_WHY ? `${text.slice(0, LONGEST_WHY)}…` : text;
}
