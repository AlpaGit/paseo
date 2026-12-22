const SEPARATORS = /[^\p{L}\p{N}\p{M}\p{Co}]+/u;
/** Shorter starts of words match too much of the index to be worth reading. */
const MIN_PREFIX = 3;

/** Lower case without accents, one character for one, so a position holds in the original. */
export function fold(text: string): string {
  return text
    .replace(/[\x80-\uffff]/g, (char) => char.normalize("NFD").charAt(0).toLowerCase().charAt(0))
    .toLowerCase();
}

export interface Query {
  /** What the index is asked: every word, in any order. */
  match: string;
  /** What the message must hold, as typed: the index knows words, not their order or punctuation. */
  terms: RegExp[];
}

function termPattern(term: string): RegExp {
  const words = term.trim().split(/\s+/);
  return new RegExp(words.map((word) => word.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")).join("\\s+"));
}

/** Null when the query holds no word. Quotes keep words together. */
export function parseQuery(query: string): Query | null {
  const asked = new Set<string>();
  const terms: RegExp[] = [];
  for (const [part] of fold(query).matchAll(/"[^"]+"|[^\s"]+/g)) {
    const term = part.replaceAll('"', "");
    const words = term.split(SEPARATORS).filter(Boolean);
    const last = words.at(-1);
    if (last === undefined) continue;
    for (const word of words.slice(0, -1)) asked.add(`"${word}"`);
    asked.add(last.length >= MIN_PREFIX ? `"${last}"*` : `"${last}"`);
    terms.push(termPattern(term));
  }
  return terms.length > 0 ? { match: [...asked].join(" AND "), terms } : null;
}

/** What a cut can leave of an emoji at either end. */
const HALF_CHARACTER = /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g;
const EXCERPT_BEFORE = 80;
const EXCERPT_AFTER = 170;

/** The words around the first term, or null when a term is missing. */
export function excerpt(text: string, terms: readonly RegExp[]): string | null {
  const folded = fold(text);
  const places = terms.map((term) => folded.search(term));
  const [place] = places;
  if (place === undefined || places.includes(-1)) return null;
  const start = Math.max(0, place - EXCERPT_BEFORE);
  const end = Math.min(text.length, place + EXCERPT_AFTER);
  const words = text.slice(start, end).replace(HALF_CHARACTER, "").replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${words}${end < text.length ? "…" : ""}`;
}
