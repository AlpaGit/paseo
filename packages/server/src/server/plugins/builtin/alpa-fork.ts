import { randomUUID } from "node:crypto";
import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import type { Logger } from "pino";
import { buildAgentForkContextAttachment } from "../../agent/activity-curator.js";
import { ensureAgentLoaded } from "../../agent/agent-loading.js";
import type { AgentManager, ManagedAgent } from "../../agent/agent-manager.js";
import { startCreatedAgentInitialPrompt } from "../../agent/agent-prompt.js";
import type { AgentStorage, StoredAgentRecord } from "../../agent/agent-storage.js";
import type { AgentSubscriptions } from "../../agent/agent-subscriptions/index.js";
import type { AgentTimelineRow } from "../../agent/agent-timeline-store-types.js";
import type { BoundCreateAgentCommand } from "../../agent/create-agent/create.js";
import { buildConfigOverrides } from "../../persistence-hooks.js";

/**
 * Our fork's seam for `plugins/alpa`, which runs in this process: an agent copied with its native
 * session. The other side is plugins/alpa/server/fork/host.ts. See FORK.md.
 */
const HOST = Symbol.for("paseo.fork.alpa.fork");

interface ForkHostDeps {
  agentManager: AgentManager;
  agentStorage: AgentStorage;
  agentSubscriptions: AgentSubscriptions;
  createAgent: BoundCreateAgentCommand;
  logger: Logger;
}

/** The end of the reply the copy stops after. Null copies the chat as it stands. */
export type ForkPoint = { seq: number } | { messageId: string } | null;

interface Request {
  /** The plugin gives the fork what it keeps by agent, before the fork does anything. */
  onFork(agentId: string): Promise<void>;
}

interface CopyRequest extends Request {
  agentId: string;
  title: string | null;
  through: ForkPoint;
}

interface DelegateRequest extends Request {
  agentId: string;
  title: string;
  task: string;
}

export interface ForkedAgent {
  agentId: string;
  workspaceId: string | null;
}

/** The prompt a copy through `point` stops before, null when nothing follows it. */
export function promptAfter(rows: readonly AgentTimelineRow[], point: ForkPoint): string | null {
  if (!point) return null;
  const at =
    "seq" in point
      ? rows.findIndex((row) => row.seq === point.seq)
      : rows.findLastIndex(
          ({ item }) => item.type === "assistant_message" && item.messageId === point.messageId,
        );
  if (at < 0) throw new Error("Selected timeline position is no longer available.");
  for (const { item } of rows.slice(at + 1)) {
    if (item.type === "user_message" && item.messageId) return item.messageId;
    // A turn no prompt opened: no native session can be cut there.
    if (item.type === "user_message" || item.type === "assistant_message") {
      throw new Error("No prompt follows the selected reply");
    }
  }
  return null;
}

/** Labels Paseo wrote describe the source's own place: its parent, its tabs, its schedule. */
function ownLabels(record: StoredAgentRecord, parentAgentId: string | null) {
  const labels = Object.entries(record.labels).filter(([name]) => !name.startsWith("paseo."));
  if (parentAgentId) labels.push([PARENT_AGENT_ID_LABEL, parentAgentId]);
  return Object.fromEntries(labels);
}

export function exposeForkHost(deps: ForkHostDeps): void {
  const { agentManager, agentStorage, agentSubscriptions, logger } = deps;

  async function requireRecord(agentId: string): Promise<StoredAgentRecord> {
    const record = await agentStorage.get(agentId);
    if (!record) throw new Error(`Agent not found: ${agentId}`);
    return record;
  }

  async function timelineRows(agentId: string) {
    return (await agentManager.fetchTimeline(agentId, { direction: "tail", limit: 0 })).rows;
  }

  /**
   * The fork is the source's stored record under a new id, its session a copy, opened the way any
   * stored agent is: Paseo then reads the copied history, runs the plugins' hooks and publishes it.
   * Null when the session cannot be copied.
   */
  async function open(
    input: CopyRequest,
    parentAgentId: string | null,
  ): Promise<ManagedAgent | null> {
    await ensureAgentLoaded(input.agentId, { agentManager, agentStorage, logger });
    const beforeMessageId = input.through
      ? promptAfter(await timelineRows(input.agentId), input.through)
      : null;
    const persistence = await agentManager.copyConversation(input.agentId, { beforeMessageId });
    if (!persistence) return null;

    const source = await requireRecord(input.agentId);
    const now = new Date().toISOString();
    const id = randomUUID();
    await agentStorage.upsert({
      id,
      provider: source.provider,
      cwd: source.cwd,
      workspaceId: source.workspaceId,
      createdAt: now,
      updatedAt: now,
      lastActivityAt: now,
      lastUserMessageAt: source.lastUserMessageAt,
      title: input.title,
      labels: ownLabels(source, parentAgentId),
      metadata: source.metadata,
      lastStatus: "closed",
      lastModeId: source.lastModeId,
      config: source.config,
      launchEnv: source.launchEnv,
      background: source.background,
      persistence,
    });
    try {
      await input.onFork(id);
      const fork = await ensureAgentLoaded(id, { agentManager, agentStorage, logger });
      // A tool call the copy caught at work ends in the original alone.
      for (const { item } of await timelineRows(id)) {
        if (item.type !== "tool_call" || item.status !== "running") continue;
        await agentManager.appendTimelineItem(id, { ...item, status: "canceled", error: null });
      }
      return fork;
    } catch (error) {
      await agentStorage.remove(id);
      throw error;
    }
  }

  async function copyOrNull(input: CopyRequest, parentAgentId: string | null) {
    try {
      return await open(input, parentAgentId);
    } catch (error) {
      logger.warn({ err: error, agentId: input.agentId }, "Could not copy the agent's session");
      return null;
    }
  }

  function followFrom(parentAgentId: string, targetAgentId: string) {
    return agentSubscriptions.subscribe({
      subscriberAgentId: parentAgentId,
      targetAgentId,
      boundToParent: true,
      initiallyActive: true,
      awaitingInitialRun: true,
    });
  }

  async function copy(input: CopyRequest): Promise<ForkedAgent | null> {
    const fork = await copyOrNull(input, null);
    return fork && { agentId: fork.id, workspaceId: fork.workspaceId ?? null };
  }

  /** Forks `agentId` into its own subagent, at work on `task`. */
  async function delegate(input: DelegateRequest): Promise<{ agentId: string; copied: boolean }> {
    const { agentId: parentAgentId, title, task, onFork } = input;
    const source = { kind: "agent-message", agentId: parentAgentId } as const;
    const fork = await copyOrNull(
      { agentId: parentAgentId, title, through: null, onFork },
      parentAgentId,
    );
    if (fork) {
      await followFrom(parentAgentId, fork.id);
      try {
        await startCreatedAgentInitialPrompt({
          agentManager,
          agentStorage,
          agentId: fork.id,
          prompt: task,
          source,
          logger,
        });
      } catch (error) {
        await agentSubscriptions.unsubscribe({
          subscriberAgentId: parentAgentId,
          targetAgentId: fork.id,
        });
        throw error;
      }
      return { agentId: fork.id, copied: true };
    }

    const record = await requireRecord(parentAgentId);
    if (!record.workspaceId) throw new Error("This agent belongs to no workspace");
    const { attachment } = buildAgentForkContextAttachment({
      rows: await timelineRows(parentAgentId),
      agentTitle: record.title,
      cwd: record.cwd,
    });
    const created = await deps.createAgent({
      kind: "session",
      config: {
        ...buildConfigOverrides(record),
        provider: record.provider,
        cwd: record.cwd,
        title,
      },
      workspaceId: record.workspaceId,
      background: record.background === true,
      initialPrompt: task,
      attachments: [attachment],
      source,
      labels: ownLabels(record, parentAgentId),
      metadata: record.metadata,
      env: record.launchEnv,
      provisionalTitle: title,
      firstAgentContext: { prompt: task },
      onAgentReady: async (agent) => {
        await onFork(agent.id);
        await followFrom(parentAgentId, agent.id);
      },
    });
    if (created.initialPromptError) throw created.initialPromptError;
    return { agentId: created.snapshot.id, copied: false };
  }

  Reflect.set(globalThis, HOST, { copy, delegate });
}
