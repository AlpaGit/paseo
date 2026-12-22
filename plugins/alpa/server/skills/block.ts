import type { Skill } from "./library.js";

/** What agents read of the skills, in English like every prompt of Paseo. */

export const LOAD_TOOL = "load_skill";

export interface Selection {
  /** Followed in every task. */
  given: readonly Skill[];
  /** Loaded when a task calls for them. */
  listed: readonly Skill[];
  /** Names the agent's CLI lists already, from the user's own skill folders. */
  known: ReadonlySet<string>;
}

/** The instructions a session starts with; null when there is nothing to say. */
export function skillsPrompt(selection: Selection, loads: boolean): string | null {
  const { given } = selection;
  const list = loads ? listing(selection) : [];
  if (given.length + list.length === 0) return null;
  const intro = [
    "Skills: instructions for kinds of tasks.",
    ...(given.length > 0 ? ["Follow each one given whole below in every task it applies to."] : []),
    ...(list.length > 0
      ? [
          `Those listed by name and description: when a task matches one, load it with the ${LOAD_TOOL} tool first, then follow it.`,
        ]
      : []),
  ].join(" ");
  return [intro, ...given.map(whole), ...list].join("\n\n");
}

/** The tool's description. An agent that gets no instructions reads its skills here. */
export function toolDescription(selection: Selection, instructed: boolean): string {
  const base = "Load a skill by its name: its instructions whole, to follow for the task at hand.";
  if (instructed) return base;
  const { given } = selection;
  const apply =
    given.length === 0
      ? []
      : [
          `These apply to all your work here: before you start, load each one your instructions do not already hold, then follow it. ${names(given)}.`,
        ];
  const list = listing(selection);
  const others = list.length > 0 ? ["When a task matches one of these, load it first."] : [];
  return [base, ...apply, ...others, ...list].join("\n\n");
}

/** What the tool answers. */
export function whole({ name, body, folder }: Skill): string {
  const files = folder ? `\nIts other files are in ${folder}\n` : "";
  return `<skill name="${name}">\n${body}\n${files}</skill>`;
}

function listing({ listed, known }: Selection): string[] {
  const fresh = listed.filter(({ name }) => !known.has(name));
  const twice = listed.filter(({ name }) => known.has(name));
  return [
    ...(fresh.length > 0
      ? [
          `Listed skills:\n${fresh.map(({ name, description }) => `- ${name}: ${description}`).join("\n")}`,
        ]
      : []),
    // One entry a name: the CLI's list describes it, and this says which text counts.
    ...(twice.length > 0
      ? [`Load these with ${LOAD_TOOL} too, not with your own skill tool: ${names(twice)}.`]
      : []),
  ];
}

function names(skills: readonly Skill[]): string {
  return skills.map(({ name }) => name).join(", ");
}

/** About four characters a token in English prose. */
export function estimateTokens(text: string): number {
  return Math.round(text.length / 4);
}
