import { rmdir } from "node:fs/promises";
import type { Logger } from "pino";
import type { AgentManager } from "../../agent/agent-manager.js";
import type { AgentClient } from "../../agent/agent-sdk-types.js";
import type { AgentStorage, StoredAgentRecord } from "../../agent/agent-storage.js";
import type { AgentSubscriptions } from "../../agent/agent-subscriptions/index.js";
import type { AgentTimeline, TimelineEntry } from "../../agent/timeline/index.js";
import { buildConfigOverrides } from "../../persistence-hooks.js";
import type { ScheduleService } from "../../schedule/service.js";
import type { WorkspaceProvisioningService } from "../../session/workspace-provisioning/workspace-provisioning-service.js";
import type { ProjectRegistry, WorkspaceRegistry } from "../../workspace-registry.js";
import type { ScheduleCadence, ScheduleTarget } from "@getpaseo/protocol/schedule/types";
import { setAgentIdReader, setBeforeStoredAgentOpens, setHeartbeatHold } from "./alpa-open.js";

/**
 * Our fork's seam for `plugins/alpa`, which runs in this process: chats written with their past,
 * and the moment before a stored one opens its first session. The other side is
 * plugins/alpa/server/import/host.ts. See FORK.md.
 */
const HOST = Symbol.for("paseo.fork.alpa.import");

/** The cadence of a schedule being imported: far from due until it is paused. */
const FAR_CADENCE = { type: "cron", expression: "0 0 29 2 *" } as const;

interface ImportHostDeps {
  agentManager: AgentManager;
  agentStorage: AgentStorage;
  timeline: AgentTimeline;
  projectRegistry: ProjectRegistry;
  workspaceRegistry: WorkspaceRegistry;
  workspaceProvisioning: WorkspaceProvisioningService;
  scheduleService: ScheduleService;
  agentSubscriptions: Pick<AgentSubscriptions, "subscribe">;
  getClient(provider: string): AgentClient | undefined;
  logger: Logger;
}

interface PlaceRequest {
  workspaceId: string;
  title: string;
  /** Null for a chat with no folder: Paseo gives it one of its own. */
  cwd: string | null;
  project: { folder: string; name: string } | null;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  pinnedAt: string | null;
}

interface PausedScheduleRequest {
  /** The import's own mark, its name until it is finished. */
  mark: string;
  prompt: string;
  target: ScheduleTarget;
  maxRuns: number | null;
  expiresAt: string | null;
}

export function exposeImportHost(deps: ImportHostDeps): void {
  const { agentManager, agentStorage, timeline, projectRegistry, workspaceRegistry } = deps;

  /** The project each folder was found to be in: finding it runs git, for hundreds of chats. */
  const projectsByFolder = new Map<string, string>();

  /** The project of a folder, and whether this call made it. */
  async function projectFor(project: { folder: string; name: string }) {
    const known = projectsByFolder.get(project.folder);
    if (known !== undefined && (await projectRegistry.get(known)))
      return { projectId: known, created: false };
    const before = new Set((await projectRegistry.list()).map(({ projectId }) => projectId));
    const record = await deps.workspaceProvisioning.findOrCreateProjectForDirectory(project.folder);
    const created = !before.has(record.projectId);
    if (created && project.name !== record.displayName) {
      await projectRegistry.update(record.projectId, (current) => ({
        ...current,
        customName: project.name,
      }));
    }
    projectsByFolder.set(project.folder, record.projectId);
    return { projectId: record.projectId, created };
  }

  async function place(input: PlaceRequest) {
    const { workspaceId, title, cwd } = input;
    const existing = await workspaceRegistry.get(workspaceId);
    const project = !existing && cwd && input.project ? await projectFor(input.project) : null;
    const workspace =
      existing ??
      (cwd
        ? await deps.workspaceProvisioning.createWorkspaceForDirectory(
            cwd,
            title,
            project?.projectId,
            { workspaceId },
          )
        : await deps.workspaceProvisioning.createWorkspaceForManagedDirectory({
            workspaceId,
            title,
          }));
    const { createdAt, updatedAt, archivedAt, pinnedAt } = input;
    const dates = { createdAt, updatedAt, archivedAt, pinnedAt };
    const isAsAsked = (Object.keys(dates) as (keyof typeof dates)[]).every(
      (date) => (workspace[date] ?? null) === dates[date],
    );
    if (!isAsAsked)
      await workspaceRegistry.update(workspaceId, (current) => ({ ...current, ...dates }));
    return {
      cwd: workspace.cwd,
      createdProjectId: project?.created ? project.projectId : null,
    };
  }

  /** Leaves a workspace that is the user's too: another agent is in it, or a file in its folder. */
  async function removeWorkspace(workspaceId: string): Promise<boolean> {
    const workspace = await workspaceRegistry.get(workspaceId);
    if (!workspace) return true;
    const agents = await agentStorage.listByWorkspaces([workspaceId], { includeArchived: true });
    if (agents.length > 0) return false;
    if (workspace.isPaseoOwnedDirectory) {
      try {
        await rmdir(workspace.cwd);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
      }
    }
    await workspaceRegistry.remove(workspaceId);
    return true;
  }

  /** Removes a project the import made, unless a workspace is in it. */
  async function removeProject(projectId: string): Promise<boolean> {
    const used = (await workspaceRegistry.listAll()).some(
      (workspace) => workspace.projectId === projectId,
    );
    if (!used) await projectRegistry.remove(projectId);
    return !used;
  }

  /** Writes rows at the end of the history, which the first ones make. Answers its last seq. */
  async function write(agentId: string, entries: readonly TimelineEntry[]): Promise<number> {
    const scope = { agentId };
    const imported = await timeline.importHistory(scope, entries);
    if (imported.kind === "imported") return imported.head.seq;
    if (entries.length > 0) await timeline.append(scope, entries);
    return (await timeline.describe(scope))?.seq ?? 0;
  }

  /** Stores the record and tells the apps. */
  async function save(record: StoredAgentRecord): Promise<void> {
    await agentStorage.upsert(record);
    agentManager.dispatchStoredAgentUpdated(record);
  }

  /**
   * Removes the record. The store refuses writes to a removed id until the daemon restarts, against
   * a late one of its session: nothing has it open here, and the import may bring it again.
   */
  async function removeRecord(agentId: string): Promise<void> {
    await agentStorage.remove(agentId);
    agentStorage.abandonDelete(agentId);
  }

  async function remove(agentId: string): Promise<void> {
    const record = await agentStorage.get(agentId);
    if (record) agentStorage.beginDelete(agentId);
    if (agentManager.getAgent(agentId)) await agentManager.closeAgent(agentId);
    await agentManager.flush();
    await timeline.delete({ agentId });
    await removeRecord(agentId);
    if (!record) return;
    await agentManager.notifyAgentRemoved(record);
  }

  /**
   * `remove` for one that no session here has open, from inside `exclusive`. Whoever wants to open
   * it meanwhile waits, then is told it is gone.
   */
  async function removeStored(agentId: string): Promise<void> {
    const record = await agentStorage.get(agentId);
    await agentManager.deleteAgentState(agentId);
    await removeRecord(agentId);
    if (!record) return;
    // Not waited for: who hears of it may want this agent's lane, which the caller holds.
    void agentManager
      .notifyAgentRemoved(record)
      .catch((err: unknown) => deps.logger.warn({ err, agentId }, "Could not tell of a removal"));
  }

  async function copySession(input: { provider: string; sessionId: string; cwd: string }) {
    const client = deps.getClient(input.provider);
    if (!client?.copySession) throw new Error(`${input.provider} cannot copy a session`);
    return client.copySession(input);
  }

  /**
   * Starts a segment with no session: Paseo then gives its first prompt the history before it, as
   * after a provider switch.
   */
  async function startSegment(agentId: string, from: string): Promise<void> {
    const record = await agentStorage.get(agentId);
    if (!record) throw new Error(`Agent not found: ${agentId}`);
    const scope = { agentId };
    const context = { includedItems: 0, truncated: false, charCount: 0, budgetChars: 0 };
    const intent = await timeline.beginProviderSwitch(scope, {
      messageId: "",
      fromProvider: from,
      fromPersistence: null,
      toProvider: record.provider,
      toConfig: buildConfigOverrides(record),
      targetPersistence: record.persistence ?? null,
      context,
    });
    await timeline.commitProviderSwitch(scope, intent.id, {
      markerEntry: {
        item: {
          type: "provider_switch",
          fromProvider: from,
          toProvider: record.provider,
          context,
        },
        provider: record.provider,
      },
    });
    await timeline.completeProviderSwitch(scope, intent.id);
  }

  async function createPausedSchedule({ mark, ...input }: PausedScheduleRequest): Promise<string> {
    const { id } = await deps.scheduleService.create({
      ...input,
      name: mark,
      cadence: FAR_CADENCE,
      runOnCreate: false,
    });
    await deps.scheduleService.pause(id);
    return id;
  }

  /** The schedule a cut left under `mark`, which no other one bears. */
  async function findSchedule(mark: string): Promise<string | null> {
    return (await deps.scheduleService.list()).find(({ name }) => name === mark)?.id ?? null;
  }

  /** Gives it its name and its cadence, paused; one that has them already is left as it is. */
  async function finishSchedule(
    mark: string,
    own: { name: string; cadence: ScheduleCadence },
  ): Promise<void> {
    const id = await findSchedule(mark);
    if (!id) return;
    await deps.scheduleService.pause(id);
    await deps.scheduleService.update({ id, ...own });
  }

  async function scheduleStatus(id: string): Promise<"active" | "paused" | "completed" | null> {
    const all = await deps.scheduleService.list();
    return all.find((schedule) => schedule.id === id)?.status ?? null;
  }

  Reflect.set(globalThis, HOST, {
    place,
    removeWorkspace,
    removeProject,
    write,
    save,
    remove,
    removeStored,
    startSegment,
    createPausedSchedule,
    finishSchedule,
    findSchedule,
    scheduleStatus,
    head: async (agentId: string) => (await timeline.describe({ agentId }))?.seq ?? null,
    record: (agentId: string) => agentStorage.get(agentId),
    hasSession: async (provider: string, sessionId: string) => {
      const taken = await agentStorage.listByProviderSession(provider, sessionId, {
        includePreviousSessions: true,
      });
      return taken.length > 0;
    },
    // Paseo opens, closes and archives an agent in this same lane.
    exclusive: agentManager.runLifecycleMutation.bind(agentManager),
    isBusy: (agentId: string) =>
      agentManager.getAgent(agentId) !== null ||
      agentManager.capturePreClosureActiveState(agentId).wasActive,
    copySession,
    /** At its own next time, or at `at`: one already past runs once. */
    resumeSchedule: async (id: string, at?: number) =>
      void (await deps.scheduleService.resume(id, at === undefined ? undefined : new Date(at))),
    pauseSchedule: async (id: string) => void (await deps.scheduleService.pause(id)),
    /** Where every schedule stands: what the way back to a1pa tells it. */
    listSchedules: async () =>
      (await deps.scheduleService.list()).map(
        ({ id, status, target, nextRunAt, maxRuns, runs }) => {
          const running = runs.find((run) => run.status === "running");
          const ended = runs.length - (running ? 1 : 0);
          return {
            id,
            status,
            agentId: target.type === "agent" ? target.agentId : null,
            next: nextRunAt === null ? null : Date.parse(nextRunAt),
            left: maxRuns === null ? null : Math.max(0, maxRuns - ended),
            begun: runs.length,
            /** When the run at work was due. */
            running: running ? Date.parse(running.scheduledFor) : null,
            agents: runs.flatMap((run) => (run.agentId ? [run.agentId] : [])),
          };
        },
      ),
    /** While `holds` says so, an agent's due heartbeat stays due. */
    setHeartbeatHold,
    closeAgent: (agentId: string) => agentManager.closeAgent(agentId),
    /** The parent hears how the work its child is about to take up ends. */
    followChild: async (parentAgentId: string, childAgentId: string) =>
      void (await deps.agentSubscriptions.subscribe({
        subscriberAgentId: parentAgentId,
        targetAgentId: childAgentId,
        boundToParent: true,
        initialState: { kind: "starting" },
      })),
    stopTurn: async (agentId: string) => {
      if (agentManager.hasInFlightRun(agentId)) await agentManager.cancelAgentRun(agentId);
    },
    setAgentIdReader,
    removeSchedule: (id: string) => deps.scheduleService.delete(id),
    beforeOpen: (run: (agentId: string) => Promise<void>) =>
      setBeforeStoredAgentOpens((agentId) =>
        agentManager.runLifecycleMutation(agentId, () => run(agentId)),
      ),
  });
}
