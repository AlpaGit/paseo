import { IMPORT_KEY, importMetadataSchema } from "../../shared/import/contracts.js";
import { accountStore } from "../accounts/store.js";
import { DecisionStore } from "../decisions/store.js";
import { findWritten } from "./database.js";
import type { StoredAgent, TidyHost } from "./host.js";
import type { Chat } from "./judge.js";
import type { TidyState } from "./store.js";

const PARENT_LABEL = "paseo.parent-agent-id";
const SCHEDULE_LABEL = "paseo.schedule-id";
const OPEN_TAB_LABEL = "paseo.open-agent-tab.";

/** What the records do not say, read once for a whole pass. */
export interface Context {
  /** Agents a wake-up or a schedule writes to. */
  scheduled: ReadonlySet<string>;
  /** Schedules whose runs the user asked to leave in the list. */
  keepingRuns: ReadonlySet<string>;
  pinned: ReadonlySet<string>;
  /** Agents with a question for the user, or a turn to take up once a limit ends. */
  waiting: ReadonlySet<string>;
  written: ReturnType<typeof findWritten>;
  workspaceOf: ReadonlyMap<string, string | undefined>;
  kept: TidyState["kept"];
}

async function findWaiting(home: string): Promise<Set<string>> {
  const decisions = new DecisionStore(home);
  await decisions.load();
  const asked = Object.entries(decisions.data.chats)
    .filter(([, { sets }]) =>
      sets.some(({ questions }) => questions.some((one) => one.answer === null && !one.dismissed)),
    )
    .map(([agentId]) => agentId);
  const answered = decisions.data.outbox.map(({ agentId }) => agentId);
  return new Set([...asked, ...answered, ...Object.keys(await accountStore().waits())]);
}

export async function readContext(
  host: Pick<TidyHost, "workspaces" | "schedules" | "database">,
  records: readonly StoredAgent[],
  home: string,
  { kept }: TidyState,
): Promise<Context> {
  const [workspaces, schedules, waiting] = await Promise.all([
    host.workspaces(),
    host.schedules(),
    findWaiting(home),
  ]);
  const scheduled = new Set<string>();
  const keepingRuns = new Set<string>();
  for (const { id, status, target } of schedules) {
    if (target.type === "new-agent") {
      if (target.config.archiveOnFinish === false) keepingRuns.add(id);
    } else if (status !== "completed") scheduled.add(target.agentId);
  }
  return {
    scheduled,
    keepingRuns,
    pinned: new Set(workspaces.filter((one) => one.pinnedAt).map((one) => one.workspaceId)),
    waiting,
    written: findWritten(host.database),
    workspaceOf: new Map(records.map(({ id, workspaceId }) => [id, workspaceId])),
    kept,
  };
}

function hasOpenTab(labels: Readonly<Record<string, string>>): boolean {
  return Object.entries(labels).some(
    ([label, value]) => label.startsWith(OPEN_TAB_LABEL) && value === "true",
  );
}

type Imported = ReturnType<typeof importMetadataSchema.safeParse>["data"];

/** A pin is on a workspace: it says nothing of the subagents beside the pinned conversation. */
function isPinned({ workspaceId }: StoredAgent, parentId: string | null, context: Context) {
  if (workspaceId === undefined || !context.pinned.has(workspaceId)) return false;
  return parentId === null || context.workspaceOf.get(parentId) !== workspaceId;
}

function isWritten(id: string, imported: Imported, { written }: Context): boolean {
  if (written.signed.has(id)) return true;
  // An import made before `open` was noted says nothing of what was pending: it stays.
  return imported !== undefined && (written.unsigned.has(id) || imported.open !== false);
}

/** Whether the user is still to see it, or asked to. */
function isShown(record: StoredAgent, imported: Imported, { keepingRuns, kept }: Context) {
  // a1pa had not put it away: the user has not seen it finished.
  if (imported && imported.first !== "done") return true;
  if (record.requiresAttention && record.attentionReason !== "finished") return true;
  if (keepingRuns.has(record.labels[SCHEDULE_LABEL] ?? "")) return true;
  const brought = kept[record.id];
  return brought !== undefined && brought.turn === (record.lastSettledTurnId ?? null);
}

/** What the rules need of one agent. */
export function describe(
  record: StoredAgent,
  context: Context,
  isWorking: (agentId: string) => boolean,
): Chat {
  const { id, labels } = record;
  const { data: imported } = importMetadataSchema.safeParse(record.metadata[IMPORT_KEY]);
  const parentId = labels[PARENT_LABEL] ?? null;
  const launched = parentId !== null || labels[SCHEDULE_LABEL] !== undefined;
  return {
    id,
    parentId,
    launched,
    archivedAt: record.archivedAt ? Date.parse(record.archivedAt) : null,
    lastAt: Math.max(Date.parse(record.updatedAt), imported?.importedAt ?? 0),
    // Nothing is ever done to one the user started, so nothing more is asked about it.
    keep:
      !launched ||
      isWritten(id, imported, context) ||
      isPinned(record, parentId, context) ||
      context.scheduled.has(id) ||
      context.waiting.has(id) ||
      hasOpenTab(labels) ||
      isWorking(id),
    show: isShown(record, imported, context),
  };
}
