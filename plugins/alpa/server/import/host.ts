import type { Entry } from "./timeline.js";

/**
 * The daemon services this in-process plugin uses that Paseo's plugin API does not offer: a chat
 * written with its past and its dates, and the moment before a stored one opens a session. The
 * other side is packages/server/src/server/plugins/builtin/alpa-import.ts.
 */
const HOST = Symbol.for("paseo.fork.alpa.import");

export interface SessionHandle {
  provider: string;
  sessionId: string;
  nativeHandle?: unknown;
  metadata?: Record<string, unknown>;
}

/** Paseo's stored agent, as far as the import writes or reads it. */
export interface AgentRecord {
  id: string;
  provider: string;
  cwd: string;
  workspaceId?: string;
  createdAt: string;
  updatedAt: string;
  lastActivityAt?: string;
  lastUserMessageAt?: string | null;
  title?: string | null;
  labels: Record<string, string>;
  metadata: Record<string, unknown>;
  lastStatus: "closed" | "idle" | "running" | "error" | "initializing";
  lastModeId?: string | null;
  config?: {
    modeId?: string | null;
    model?: string | null;
    thinkingOptionId?: string | null;
  } | null;
  persistence?: SessionHandle | null;
  archivedAt?: string | null;
}

export type Cadence = { type: "cron"; expression: string } | { type: "every"; everyMs: number };
export type ScheduleStatus = "active" | "paused" | "completed";

export interface ScheduleState {
  id: string;
  status: ScheduleStatus;
  /** The agent it wakes; null for one that makes its own. */
  agentId: string | null;
  next: number | null;
  /** The runs left, the one at work included; null for no end by their number. */
  left: number | null;
  /** How many runs began. */
  begun: number;
  /** When the run at work was due; null when none is. */
  running: number | null;
  /** The agents its runs made. */
  agents: string[];
}

export interface ImportHost {
  place(input: {
    workspaceId: string;
    title: string;
    cwd: string | null;
    project: { folder: string; name: string } | null;
    createdAt: string;
    updatedAt: string;
    archivedAt: string | null;
    pinnedAt: string | null;
  }): Promise<{ cwd: string; createdProjectId: string | null }>;
  /** False, with nothing removed, where another agent works or a file was added. */
  removeWorkspace(workspaceId: string): Promise<boolean>;
  /** False, with nothing removed, when a workspace is in it. */
  removeProject(projectId: string): Promise<boolean>;
  /** Adds rows at the end of a history, made by the first ones. Answers its last sequence. */
  write(agentId: string, entries: readonly Entry[]): Promise<number>;
  /** The last sequence of a history; null when there is none. */
  head(agentId: string): Promise<number | null>;
  record(agentId: string): Promise<AgentRecord | null>;
  save(record: AgentRecord): Promise<void>;
  remove(agentId: string): Promise<void>;
  /** The same for one that is not open, inside `exclusive`. */
  removeStored(agentId: string): Promise<void>;
  /**
   * Runs `operation` while no session of this agent opens, closes or is prepared. It must not open
   * the agent itself.
   */
  exclusive<T>(agentId: string, operation: () => Promise<T>): Promise<T>;
  /** Whether it is open here, or a message waits for it. */
  isBusy(agentId: string): boolean;
  /** Whether an agent here runs, or ran, on this session. */
  hasSession(provider: string, sessionId: string): Promise<boolean>;
  /** Copies a session no agent here has opened, and leaves it as it was. */
  copySession(input: {
    provider: string;
    sessionId: string;
    cwd: string;
  }): Promise<SessionHandle | null>;
  /** From here on, a first message carries the end of the history before it. */
  startSegment(agentId: string, from: string): Promise<void>;
  /** One that bears the import's mark until `finishSchedule` gives it its name and cadence. */
  createPausedSchedule(input: {
    mark: string;
    prompt: string;
    target:
      | { type: "agent"; agentId: string }
      | {
          type: "new-agent";
          config: {
            provider: string;
            cwd: string;
            title: string;
            archiveOnFinish: boolean;
            modeId?: string;
            model?: string;
            thinkingOptionId?: string;
          };
        };
    maxRuns: number | null;
    expiresAt: string | null;
  }): Promise<string>;
  finishSchedule(mark: string, own: { name: string; cadence: Cadence }): Promise<void>;
  findSchedule(mark: string): Promise<string | null>;
  scheduleStatus(id: string): Promise<ScheduleStatus | null>;
  /** At its own next time, or at `at` (ms): one already past runs once, at once. */
  resumeSchedule(id: string, at?: number): Promise<void>;
  pauseSchedule(id: string): Promise<void>;
  listSchedules(): Promise<ScheduleState[]>;
  /** While `holds` says so, a due schedule stays due, and its run is not counted. */
  setScheduleHold(
    holds: (schedule: { id: string; target: { agentId?: string } }) => boolean,
  ): () => void;
  /** Its session ends; a message opens it again. */
  closeAgent(agentId: string): Promise<void>;
  removeSchedule(id: string): Promise<void>;
  /** The parent hears how the work its child is about to take up ends. */
  followChild(parentAgentId: string, childAgentId: string): Promise<void>;
  stopTurn(agentId: string): Promise<void>;
  /** From here on, Paseo's own tools read an agent's id through `read`. */
  setAgentIdReader(read: (id: string) => string): () => void;
  /** Runs before a stored agent opens a session it will write to, inside `exclusive`. */
  beforeOpen(run: (agentId: string) => Promise<void>): () => void;
}

export function findImportHost(): ImportHost | null {
  return ((globalThis as Record<symbol, unknown>)[HOST] as ImportHost | undefined) ?? null;
}

export function importHost(): ImportHost {
  const host = findImportHost();
  if (!host) throw new Error("The daemon is still starting");
  return host;
}
