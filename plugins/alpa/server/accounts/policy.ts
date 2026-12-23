import type { SwitchingSettings, UsageWindow } from "../../shared/accounts/contracts.js";
import { scopeBinds, windowScope } from "../../shared/accounts/names.js";

/**
 * Which account a chat should run on: a1pa's "most room" rule, as pure functions.
 *
 * Room is measured on the 5-hour threshold's scale: a window at its threshold leaves as much room
 * as the 5-hour window at its own, and each side of the threshold is linear. With one threshold for
 * all windows, room is what is left.
 */

const WEEK_SECONDS = 7 * 86_400;
/** A chat only leaves early for an account with this much more room. */
const EARLY_ADVANTAGE = 10;
export const EARLY_INTERVAL_MS = 5 * 60_000;
/** An early move is decided on recent numbers only. */
const EARLY_MAX_AGE_MS = 60 * 60_000;

export interface Candidate {
  id: string;
  key: string | null;
  signedIn: boolean;
  manualOnly: boolean;
  /** Its own threshold, in place of the 5-hour one. */
  threshold?: number;
  limitedUntil: number | null;
  /** Null when nothing was ever read. */
  windows: readonly UsageWindow[] | null;
  readAt: number | null;
}

/** `own`: the account's threshold. Like the 5-hour one, it holds for a week with none of its own. */
export function windowThreshold(
  window: UsageWindow,
  settings: SwitchingSettings,
  own = settings.threshold,
): number {
  const weekly = window.durationSeconds !== null && window.durationSeconds >= WEEK_SECONDS;
  return weekly ? (settings.weekThreshold ?? own) : own;
}

/** The windows that bind `model`: the account's own, and those of that model. Elapsed ones are empty. */
export function bindingWindows(
  windows: readonly UsageWindow[],
  model: string | null,
  now: number,
): UsageWindow[] {
  return windows
    .filter(({ id }) => !id.startsWith("code_review") && scopeBinds(windowScope(id), model))
    .map((window) => atInstant(window, now));
}

/** A window past its reset is empty, whatever was last read of it. */
function atInstant(window: UsageWindow, now: number): UsageWindow {
  const elapsed = window.resetsAt !== null && window.resetsAt <= now;
  return elapsed ? { ...window, usedPct: 0, resetsAt: null } : window;
}

function windowRoom(window: UsageWindow, settings: SwitchingSettings, threshold?: number): number {
  const own = windowThreshold(window, settings, threshold);
  const reserve = 100 - settings.threshold;
  if (window.usedPct <= own) return reserve + ((own - window.usedPct) / own) * settings.threshold;
  return Math.max(0, ((100 - window.usedPct) / (100 - own)) * reserve);
}

export interface Standing {
  room: number;
  /** The window that leaves the least room; null without any reading. */
  window: UsageWindow | null;
  overThreshold: boolean;
}

/** Nothing read counts as an account at its threshold: better than a full one, no better than that. */
export function standing(
  windows: readonly UsageWindow[] | null,
  model: string | null,
  settings: SwitchingSettings,
  now: number,
  threshold?: number,
): Standing {
  const binding = bindingWindows(windows ?? [], model, now);
  let tightest: UsageWindow | null = null;
  let room = Number.POSITIVE_INFINITY;
  for (const window of binding) {
    const left = windowRoom(window, settings, threshold);
    if (left < room) [room, tightest] = [left, window];
  }
  if (!tightest) return { room: 100 - settings.threshold, window: null, overThreshold: false };
  return {
    room,
    window: tightest,
    overThreshold: tightest.usedPct >= windowThreshold(tightest, settings, threshold),
  };
}

export interface PickInput {
  candidates: readonly Candidate[];
  current: Candidate;
  model: string | null;
  settings: SwitchingSettings;
  now: number;
  /** Accounts this interrupted turn already ran into a limit on. */
  tried?: ReadonlySet<string>;
}

function standingOf(
  { windows, threshold }: Candidate,
  { model, settings, now }: PickInput,
): Standing {
  return standing(windows, model, settings, now, threshold);
}

function eligible({ candidates, current, now, tried }: PickInput): Candidate[] {
  return candidates.filter(
    (candidate) =>
      candidate.id !== current.id &&
      candidate.signedIn &&
      !candidate.manualOnly &&
      !tried?.has(candidate.id) &&
      (candidate.limitedUntil ?? 0) <= now &&
      (candidate.key === null || candidate.key !== current.key),
  );
}

function roomiest(
  candidates: readonly Candidate[],
  input: PickInput,
  accept: (standing: Standing, candidate: Candidate) => boolean,
): Candidate | null {
  let best: Candidate | null = null;
  let bestRoom = 0;
  for (const candidate of candidates) {
    const state = standingOf(candidate, input);
    if (state.room <= bestRoom || !accept(state, candidate)) continue;
    [best, bestRoom] = [candidate, state.room];
  }
  return best;
}

/** Where a chat goes once its account refuses: any account with room, even over its thresholds. */
export function pickAfterLimit(input: PickInput): Candidate | null {
  return roomiest(eligible(input), input, () => true);
}

/** Where a chat goes before a limit, or null to stay: under every threshold, with clearly more room. */
export function pickBeforeLimit(input: PickInput): Candidate | null {
  const current = standingOf(input.current, input);
  if (!current.overThreshold) return null;
  return roomiest(
    eligible(input),
    input,
    (state, candidate) =>
      state.window !== null &&
      !state.overThreshold &&
      input.now - (candidate.readAt ?? 0) <= EARLY_MAX_AGE_MS &&
      state.room >= current.room + EARLY_ADVANTAGE,
  );
}

/** When the account can answer again: its last full window's reset. Null when no window is full. */
export function fullUntil(
  windows: readonly UsageWindow[],
  model: string | null,
  now: number,
): number | null {
  const resets = bindingWindows(windows, model, now)
    .filter((window) => window.usedPct >= 99 && window.resetsAt !== null)
    .map((window) => window.resetsAt!);
  return resets.length > 0 ? Math.max(...resets) : null;
}
