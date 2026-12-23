import {
  importHost,
  type AgentRecord,
  type ImportHost,
  type SessionHandle,
} from "../import/host.js";

/**
 * The daemon services this in-process plugin uses to put finished agents away and delete them. The
 * other side is packages/server/src/server/plugins/builtin/alpa-tidy.ts.
 */
const HOST = Symbol.for("paseo.fork.alpa.tidy");

type SqlValue = string | number | null;

interface ReadSql {
  get<T>(sql: string, ...params: SqlValue[]): T | undefined;
  all<T>(sql: string, ...params: SqlValue[]): T[];
}

interface WriteSql extends ReadSql {
  run(sql: string, ...params: SqlValue[]): { changes: number | bigint };
  exec(sql: string): void;
}

/** The daemon's own connection to `paseo.db`: each call is one transaction, on its thread. */
export interface Database {
  read<T>(run: (sql: ReadSql) => T): T;
  write<T>(run: (sql: WriteSql) => T): T;
}

export interface StoredAgent extends AgentRecord {
  /** Those from before it changed provider. */
  previousSessions?: SessionHandle[];
  lastSettledTurnId?: string | null;
  requiresAttention?: boolean;
  attentionReason?: "finished" | "error" | "permission" | null;
}

export interface Workspace {
  workspaceId: string;
  kind: string;
  pinnedAt?: string | null;
  archivedAt: string | null;
}

export interface Schedule {
  id: string;
  status: "active" | "paused" | "completed";
  target:
    | { type: "agent"; agentId: string }
    | { type: "new-agent"; config: { archiveOnFinish?: boolean } };
}

interface OwnHost {
  database: Database;
  /** All of them, the archived ones from the disk. */
  records(): Promise<StoredAgent[]>;
  /** Those that are not archived, from memory. */
  listed(): Promise<StoredAgent[]>;
  workspaces(): Promise<Workspace[]>;
  workspace(workspaceId: string): Promise<Workspace | null>;
  schedules(): Promise<Schedule[]>;
  isWorking(agentId: string): boolean;
  /** Inside `exclusive`. Paseo archives what it launched with it. */
  archive(agentId: string): Promise<unknown>;
  restore(agentId: string): Promise<boolean>;
  deleteSessions(
    provider: string,
    sessionIds: string[],
  ): Promise<{ sessionId: string; bytes: number }[]>;
}

export interface TidyHost
  extends OwnHost, Pick<ImportHost, "exclusive" | "isBusy" | "removeStored" | "removeWorkspace"> {
  record(agentId: string): Promise<StoredAgent | null>;
}

export function findDatabase(): Database | null {
  return (Reflect.get(globalThis, HOST) as OwnHost | undefined)?.database ?? null;
}

export function tidyHost(): TidyHost {
  const own = Reflect.get(globalThis, HOST) as OwnHost | undefined;
  if (!own) throw new Error("The daemon is still starting");
  return { ...importHost(), ...own };
}
