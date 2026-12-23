import type { MatchRange } from "@getpaseo/protocol/search/text-match";

/** Anything but spaces and punctuation: Hermes has no Unicode property classes. */
const WORD = /[^\s!-/:-@[-`{-~\u00a0-\u00bf\u2000-\u206f\u3000-\u303f]+/g;
/** A shorter word is found only whole, or it would mark most of the text. */
const MIN_PREFIX = 3;

/** Lower case without accents. Its length can differ, so it never gives a position. */
function foldWord(word: string): string {
  return word
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replaceAll("œ", "oe")
    .replaceAll("æ", "ae");
}

export interface MessageWords {
  ranges: MatchRange[];
  /** Every word of the query is in the text. */
  hasEvery: boolean;
}

/** Where the query's words stand in a message, each as a word or the start of one. */
export function findMessageWords(text: string, query: string): MessageWords {
  const typed = [...query.matchAll(WORD)].map(([word]) => foldWord(word));
  const found = new Set<string>();
  const ranges: MatchRange[] = [];
  for (const token of text.matchAll(WORD)) {
    const word = foldWord(token[0]);
    const matching = typed.filter((start) =>
      start.length < MIN_PREFIX ? word === start : word.startsWith(start),
    );
    if (matching.length === 0) continue;
    for (const start of matching) found.add(start);
    ranges.push({ start: token.index, length: token[0].length });
  }
  return { ranges, hasEvery: typed.length > 0 && typed.every((word) => found.has(word)) };
}
