import type { AgentManager } from "../../agent/agent-manager.js";
import { unarchiveAgentState } from "../../agent/agent-prompt.js";
import type { AgentClient } from "../../agent/agent-sdk-types.js";
import type { AgentStorage } from "../../agent/agent-storage.js";
import type { DaemonDatabase } from "../../database/index.js";
import type { ScheduleService } from "../../schedule/service.js";
import type { WorkspaceRegistry } from "../../workspace-registry.js";

/**
 * Our fork's seam for `plugins/alpa`, which runs in this process: what it needs to put finished
 * agents away and delete them. The other side is plugins/alpa/server/tidy/host.ts. See FORK.md.
 */
const HOST = Symbol.for("paseo.fork.alpa.tidy");

interface TidyHostDeps {
  agentManager: AgentManager;
  agentStorage: AgentStorage;
  workspaceRegistry: WorkspaceRegistry;
  scheduleService: ScheduleService;
  database: DaemonDatabase;
  getClient(provider: string): AgentClient | undefined;
}

export function exposeTidyHost(deps: TidyHostDeps): void {
  const { agentManager, agentStorage, workspaceRegistry, scheduleService, database } = deps;

  /** Has a turn, a question, a queued message or background work; an idle runtime is not work. */
  function isWorking(agentId: string): boolean {
    const lifecycle = agentManager.getAgent(agentId)?.lifecycle;
    return (
      lifecycle === "running" ||
      lifecycle === "initializing" ||
      agentManager.capturePreClosureActiveState(agentId).wasActive
    );
  }

  Reflect.set(globalThis, HOST, {
    database,
    records: () => agentStorage.listAll(),
    /** Those in the list, which Paseo keeps in memory: the archived ones are read from the disk. */
    listed: () => agentStorage.listActive(),
    workspaces: () => workspaceRegistry.listAll(),
    workspace: (workspaceId: string) => workspaceRegistry.get(workspaceId),
    schedules: () => scheduleService.list(),
    isWorking,
    /** From inside the agent's lane, where it was judged. */
    archive: (agentId: string) =>
      agentManager.archiveSnapshotUnlocked(agentId, new Date().toISOString()),
    restore: (agentId: string) => unarchiveAgentState(agentStorage, agentManager, agentId),
    deleteSessions: async (provider: string, sessionIds: string[]) => {
      const client = deps.getClient(provider);
      if (!client?.deleteSessions) throw new Error(`${provider} cannot delete a session`);
      return client.deleteSessions(sessionIds);
    },
  });
}
