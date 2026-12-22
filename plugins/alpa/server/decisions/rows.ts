import { randomUUID } from "node:crypto";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import {
  AUTO_ROW,
  autoRowSchema,
  type Answer,
  type AutoRow,
} from "../../shared/decisions/contracts.js";
import type { GivenAnswer } from "./prompt.js";

type Paseo = PluginHandlerContext["paseo"];
type Decision = AutoRow["decisions"][number];

/** Paseo refuses a row over 64 KiB. The rest is for the row's own fields. */
const ROW_BYTES = 64 * 1024 - 512;
/** The user's own words are cut in the row; the agent's message has them whole. */
const OWN_WORDS = 500;
/** What those words may weigh once written: JSON escapes a character in 6 bytes at most. */
const CHANGE_BYTES = OWN_WORDS * 6 + 64;
const PAGE = 100;

/** Adds decisions to the last row while they fit, then to new ones. Rows already there only grow. */
export function addDecisions(rows: readonly AutoRow[], taken: readonly GivenAnswer[]): AutoRow[] {
  const all = [...rows];
  for (const { question, answer } of taken) {
    const decision: Decision = { question, answer, revision: 0 };
    const last = all.at(-1);
    const fits = last && weigh([...last.decisions, decision]) <= ROW_BYTES;
    if (fits) all[all.length - 1] = { ...last, decisions: [...last.decisions, decision] };
    else all.push({ id: randomUUID(), decisions: [decision] });
  }
  return all;
}

/** The most the row can come to weigh, with every decision changed to the user's own words. */
function weigh(decisions: readonly Decision[]): number {
  return Buffer.byteLength(JSON.stringify(decisions)) + decisions.length * CHANGE_BYTES;
}

export function changeDecision(row: AutoRow, index: number, answer: Answer): AutoRow {
  const { question, revision } = row.decisions[index]!;
  const kept = shownAnswer(answer);
  return {
    ...row,
    decisions: row.decisions.with(index, { question, answer: kept, revision: revision + 1 }),
  };
}

/** The answer as the row keeps it. */
export function shownAnswer(answer: Answer): Answer {
  if (answer.kind !== "own" || answer.text.length <= OWN_WORDS) return answer;
  return { kind: "own", text: `${answer.text.slice(0, OWN_WORDS - 1).trimEnd()}…` };
}

export async function writeRow(paseo: Paseo, agentId: string, row: AutoRow): Promise<void> {
  await paseo.agents
    .ref(agentId)
    .timeline.append({ type: "plugin", id: rowItemId(row.id), ...AUTO_ROW, data: row });
}

/** The row as the chat holds it now, read from its end: most changes are to a recent one. */
export async function readRow(
  paseo: Paseo,
  agentId: string,
  rowId: string,
): Promise<AutoRow | null> {
  const { timeline } = paseo.agents.ref(agentId);
  let page = await timeline.refetch({ direction: "tail", limit: PAGE });
  for (;;) {
    const found = page.entries.findLast(
      ({ item }) => item.type === "plugin" && item.id === rowItemId(rowId),
    );
    if (found?.item.type === "plugin") return autoRowSchema.parse(found.item.data);
    if (!page.hasOlder || !page.startCursor) return null;
    page = await timeline.refetch({ direction: "before", cursor: page.startCursor, limit: PAGE });
  }
}

function rowItemId(rowId: string): string {
  return `decision-${rowId}`;
}
