const SEPARATORS = /[^\p{L}\p{N}\p{M}\p{Co}]+/u;
/** Shorter starts of words match too much of the index to be worth reading. */
const MIN_PREFIX = 3;

/** Lower case without accents, one character for one, so a position holds in the original. */
export function fold(text: string): string {
  return text
    .replace(/[\x80-\uffff]/g, (char) => char.normalize("NFD").charAt(0).toLowerCase().charAt(0))
    .toLowerCase();
}

/** A word of the index can be written with one letter for two, and typed either way. */
export function spelledOut(text: string): string {
  return text.replace(/[œŒæÆ]/g, (char) => (char === "œ" || char === "Œ" ? "oe" : "ae"));
}

export interface Query {
  /** What the index is asked: every word, in any order. */
  match: string;
  /** The same without the messages that hold only a longer word; null when it is no different. */
  whole: string | null;
  words: Word[];
  /** What was typed in quotes. */
  phrases: RegExp[];
  /** What the message must hold, as typed: the index knows words, not their order or punctuation. */
  terms: RegExp[];
}

interface Word {
  text: string;
  /** A longer word that starts with it is found too. */
  isPrefix: boolean;
}

function termPattern(term: string): RegExp {
  const words = term.trim().split(/\s+/);
  return new RegExp(words.map((word) => word.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")).join("\\s+"));
}

/** Null when the query holds no word. Quotes keep words together. */
export function parseQuery(query: string): Query | null {
  const words: Word[] = [];
  const terms: RegExp[] = [];
  const phrases: RegExp[] = [];
  for (const [part] of fold(query).matchAll(/"[^"]+"|[^\s"]+/g)) {
    const term = part.replaceAll('"', "");
    const typed = spelledOut(term).split(SEPARATORS).filter(Boolean);
    if (typed.length === 0) continue;
    for (const [place, text] of typed.entries())
      words.push({ text, isPrefix: place === typed.length - 1 && text.length >= MIN_PREFIX });
    terms.push(termPattern(term));
    if (part.startsWith('"')) phrases.push(termPattern(term));
  }
  if (terms.length === 0) return null;
  const match = (star: string) =>
    [...new Set(words.map(({ text, isPrefix }) => `"${text}"${isPrefix ? star : ""}`))].join(
      " AND ",
    );
  const hasPrefix = words.some(({ isPrefix }) => isPrefix);
  return { match: match("*"), whole: hasPrefix ? match("") : null, words, phrases, terms };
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

const WORD = /[\p{L}\p{N}\p{M}\p{Co}]+/gu;
/** A palette row is short: little before the words found, so that they show on a phone too. */
const PASSAGE_BEFORE = 24;
const PASSAGE_CHARS = 180;
/** How near each other the words are looked for. */
const NEAR_CHARS = 120;

export interface Passage {
  /** One line around the words found. */
  excerpt: string;
  /** The first words found, as the message has them. */
  match: string;
}

interface Found {
  start: number;
  end: number;
  word: number;
}

function* foundWords(text: string, words: readonly Word[]): Generator<Found> {
  for (const token of text.matchAll(WORD)) {
    const folded = fold(spelledOut(token[0]));
    const word = words.findIndex((typed) =>
      typed.isPrefix ? folded.startsWith(typed.text) : folded === typed.text,
    );
    if (word !== -1) yield { start: token.index, end: token.index + token[0].length, word };
  }
}

/** The words found nearest to each other: a common word alone says little of why a message is here. */
function bestPlace(text: string, words: readonly Word[]): Found[] {
  let best: Found[] = [];
  let bestCount = 0;
  let near: Found[] = [];
  for (const found of foundWords(text, words)) {
    near = [...near.filter(({ start }) => start >= found.end - NEAR_CHARS), found];
    const count = new Set(near.map(({ word }) => word)).size;
    if (count > bestCount) {
      best = near;
      bestCount = count;
    }
    if (bestCount === words.length) break;
  }
  return best;
}

/** Null when what was typed in quotes is not there: the index knows words, not their order. */
export function passage(text: string, { words, phrases }: Query): Passage | null {
  let from = 0;
  if (phrases.length > 0) {
    const folded = fold(text);
    const places = phrases.map((phrase) => folded.search(phrase));
    if (places.includes(-1)) return null;
    from = Math.min(...places);
  }
  const found = bestPlace(text.slice(from), words).map((place) => ({
    start: place.start + from,
    end: place.end + from,
  }));
  const [first] = found;
  const anchor = first?.start ?? from;
  let end = first?.end ?? from;
  for (const next of found.slice(1)) {
    if (text.slice(end, next.start).trim() !== "") break;
    end = next.end;
  }
  let start = Math.max(0, anchor - PASSAGE_BEFORE);
  if (start > 0) start += text.slice(start, anchor).search(/\s|$/);
  const stop = Math.min(text.length, start + PASSAGE_CHARS);
  const line = text
    .slice(start, stop)
    .replace(HALF_CHARACTER, "")
    // Emphasis and code marks are noise on one line.
    .replace(/[*`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return {
    excerpt: `${start > 0 ? "…" : ""}${line}${stop < text.length ? "…" : ""}`,
    match: text.slice(anchor, end),
  };
}
