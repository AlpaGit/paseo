import { CUTOVER, CUTOVER_FEATURE, type Mode, type State } from "../../shared/skills/contracts.js";
import { glob } from "./glob.js";
import type { Skill } from "./library.js";
import {
  ANY_CODE,
  INSTRUCTIONS,
  PROJECT_PROBES,
  RUST,
  WEB_WORK,
  type Found,
  type Probes,
} from "./project.js";

/** What decides a skill's state, beside the skill and the user's choice. */
export interface Situation {
  windows: boolean;
  /** The agent has the `ask` tool. */
  asks: boolean;
  /** The agent can create others. */
  delegates: boolean;
  /** Paseo reviews its work after each turn. */
  reviewed: boolean;
  /** It has subagents of its own. */
  leads: boolean;
  /** What is not in production yet, as the user said it. */
  cutover: "project" | "feature" | null;
  found: Found;
}

export interface Verdict {
  state: State;
  /** The project's file that makes it apply. */
  because: string | null;
}

const DELEGATION = new Set(["paseo-handoff", "paseo-advisor", "paseo-committee", "orchestrator"]);

export function judge(skill: Skill, mode: Mode, situation: Situation): Verdict {
  const { name } = skill;
  // Whoever rewrites one of these changes its words, not when it applies.
  if (name === CUTOVER) return only(situation.cutover === "project");
  if (name === CUTOVER_FEATURE) return only(situation.cutover === "feature");
  if (name === "adversarial-review") return only(situation.reviewed && mode !== "off");
  // A skill about tools the agent does not have would only mislead it.
  if (name === "decisions" && !situation.asks) return only(false);
  if (DELEGATION.has(name) && !situation.delegates) return only(false);
  switch (mode) {
    case "off":
      return only(false);
    case "always":
      return only(true);
    case "offered":
      return verdict("listed");
    case "auto":
      return byConditions(skill, situation);
  }
}

function byConditions(skill: Skill, { found, windows, leads }: Situation): Verdict {
  const { name, always, paths, origin } = skill;
  if (always) return only(true);
  if (paths.length > 0) return where(found.get(ownProbe(name)), "listed");
  if (origin === "own") return verdict("listed");
  // A folder without any code says nothing of the work to come: the agent weighs it by itself.
  const elsewhere = [RUST, WEB_WORK, ANY_CODE].some((kind) => found.has(kind))
    ? "absent"
    : "listed";
  switch (name) {
    case "natural-writing":
    case "unfinished-work":
    case "quiet-windows":
    case "decisions":
      return only(true);
    case "windows-shell":
      return only(windows);
    case "rust":
      return where(found.get(RUST), elsewhere);
    case "frontend-design":
      return where(found.get(WEB_WORK), elsewhere);
    case "testing":
      return where(found.get(ANY_CODE), "listed");
    case "agents-md":
      return where(found.get(INSTRUCTIONS), "absent");
    case "orchestrator":
      return verdict(leads ? "given" : "listed");
    default:
      return verdict("listed");
  }
}

/** What to look for in a project: the kinds of work, and what the user's skills name. */
export function probesFor(skills: readonly Skill[]): Probes {
  const named = skills.filter(({ paths }) => paths.length > 0);
  if (named.length === 0) return PROJECT_PROBES;
  const probes = new Map(PROJECT_PROBES);
  for (const { name, paths } of named) {
    const matchers = paths.map(glob);
    probes.set(ownProbe(name), (file) => matchers.some((matches) => matches(file)));
  }
  return probes;
}

function ownProbe(name: string): string {
  return `skill:${name}`;
}

function verdict(state: State, because: string | null = null): Verdict {
  return { state, because };
}

function only(applies: boolean): Verdict {
  return verdict(applies ? "given" : "absent");
}

function where(file: string | undefined, otherwise: State): Verdict {
  return file === undefined ? verdict(otherwise) : verdict("given", file);
}
