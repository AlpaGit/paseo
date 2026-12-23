import type { AgentProvider } from "../../agent/agent-sdk-types.js";
import type { StoredAgentRecord } from "../../agent/agent-storage.js";

interface AgentDraftConfig {
  provider: AgentProvider;
  cwd: string;
  modeId?: string;
  model?: string;
  thinkingOptionId?: string;
}

type BeforeOpen = (agentId: string) => Promise<void>;

let beforeOpen: BeforeOpen | null = null;

export function setBeforeStoredAgentOpens(run: BeforeOpen): () => void {
  beforeOpen = run;
  return () => {
    if (beforeOpen === run) beforeOpen = null;
  };
}

interface DueSchedule {
  id: string;
  target: { type: string; agentId?: string };
}

let holdsSchedule: (schedule: DueSchedule) => boolean = () => false;

export function setScheduleHold(holds: (schedule: DueSchedule) => boolean): () => void {
  holdsSchedule = holds;
  return () => {
    if (holdsSchedule === holds) holdsSchedule = () => false;
  };
}

/**
 * Whether a due schedule stays due: its agent works, so the run would be refused and counted all
 * the same, or `plugins/alpa` has something to do first. It then runs once, however long that took.
 */
export function scheduleWaits(
  schedule: DueSchedule,
  agents: { hasInFlightRun(agentId: string): boolean },
): boolean {
  const { agentId } = schedule.target;
  return (agentId !== undefined && agents.hasInFlightRun(agentId)) || holdsSchedule(schedule);
}

let readAgentId: (id: string) => string = (id) => id;

export function setAgentIdReader(read: (id: string) => string): () => void {
  readAgentId = read;
  return () => {
    if (readAgentId === read) readAgentId = (id) => id;
  };
}

/** The agent a tool is asked for: one that came from a1pa still knows the others by their ids there. */
export function readToolAgentId(id: string): string {
  return readAgentId(id);
}

/**
 * Runs before a stored agent opens a session it will write to: `plugins/alpa` gives a chat imported
 * from a1pa its own copy of the session then. See FORK.md.
 */
export async function beforeStoredAgentOpens(agentId: string): Promise<void> {
  await beforeOpen?.(agentId);
}

/**
 * How a chat imported from a1pa lists its commands before its first message: as a draft with its
 * settings. Reading them from its own session would copy a1pa's as soon as the chat is looked at.
 * Null for any other agent. `alpa.import` is written by plugins/alpa/server/import.
 */
export function draftBeforeFirstMessage(
  record: StoredAgentRecord | null | undefined,
): AgentDraftConfig | null {
  const imported = record?.metadata?.["alpa.import"];
  if (!record || typeof imported !== "object" || imported === null) return null;
  if (!("first" in imported) || imported.first === "done") return null;
  const { modeId, model, thinkingOptionId } = record.config ?? {};
  return {
    provider: record.provider,
    cwd: record.cwd,
    ...(modeId ? { modeId } : {}),
    ...(model ? { model } : {}),
    ...(thinkingOptionId ? { thinkingOptionId } : {}),
  };
}
