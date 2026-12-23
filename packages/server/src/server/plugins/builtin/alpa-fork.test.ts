import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { AgentManager } from "../../agent/agent-manager.js";
import type {
  AgentClient,
  AgentPersistenceHandle,
  AgentTimelineItem,
} from "../../agent/agent-sdk-types.js";
import { TestAgentStorage as AgentStorage } from "../../test-utils/agent-storage.js";
import type { AgentSubscriptions } from "../../agent/agent-subscriptions/index.js";
import type { BoundCreateAgentCommand } from "../../agent/create-agent/create.js";
import {
  FakeRewindSession,
  REWIND_TEST_CAPABILITIES,
} from "../../agent/rewind/test-rewind-session.js";
import type { AgentTimelineRow } from "../../agent/agent-timeline-store-types.js";
import { exposeForkHost, promptAfter, type ForkPoint } from "./alpa-fork.js";

const user = (messageId: string): AgentTimelineItem => ({
  type: "user_message",
  text: messageId,
  messageId,
});
const reply = (messageId: string): AgentTimelineItem => ({
  type: "assistant_message",
  text: messageId,
  messageId,
});
const tool: AgentTimelineItem = {
  type: "tool_call",
  callId: "call-1",
  name: "Bash",
  status: "running",
  error: null,
  detail: { type: "unknown", input: null, output: null },
};

class CopyableSession extends FakeRewindSession {
  constructor(
    private readonly store: SessionStore,
    private readonly sessionId: string,
  ) {
    super();
    this.persistedSessionId = sessionId;
    this.history = store.histories.get(sessionId)!;
  }

  async copyConversation(input: {
    beforeMessageId: string | null;
  }): Promise<AgentPersistenceHandle | null> {
    if (!this.store.canCopy) return null;
    const { histories } = this.store;
    const source = histories.get(this.sessionId)!;
    const end = source.findIndex(
      (item) => item.type === "user_message" && item.messageId === input.beforeMessageId,
    );
    const copyId = `${this.sessionId}-copy-${histories.size}`;
    histories.set(copyId, end < 0 ? [...source] : source.slice(0, end));
    return { provider: "claude", sessionId: copyId };
  }
}

/** Provider sessions by id, each a history; a copy is a new entry. */
class SessionStore {
  readonly histories = new Map<string, AgentTimelineItem[]>();
  canCopy = true;
}

interface ForkHost {
  copy(input: {
    agentId: string;
    title: string | null;
    through: ForkPoint;
    onFork(agentId: string): Promise<void>;
  }): Promise<{
    agentId: string;
    workspaceId: string | null;
  } | null>;
  delegate(input: {
    agentId: string;
    title: string;
    task: string;
    onFork(agentId: string): Promise<void>;
  }): Promise<{
    agentId: string;
    copied: boolean;
  }>;
}

let folder: string;
beforeEach(async () => {
  folder = await createTempDir("alpa-fork-");
});
afterEach(() => removeTempDir(folder));

async function openChat(history: AgentTimelineItem[]) {
  const store = new SessionStore();
  store.histories.set("source", history);
  const client: AgentClient = {
    provider: "claude",
    capabilities: REWIND_TEST_CAPABILITIES,
    createSession: async () => new CopyableSession(store, "source"),
    resumeSession: async (handle) => new CopyableSession(store, handle.sessionId),
    fetchCatalog: async () => ({ models: [], modes: [] }),
    isAvailable: async () => true,
  };
  const logger = createTestLogger();
  const agentStorage = new AgentStorage(folder, logger);
  const agentManager = new AgentManager({
    clients: { claude: client },
    logger,
    registry: agentStorage,
  });
  const source = await agentManager.resumeAgentFromPersistence(
    { provider: "claude", sessionId: "source" },
    { cwd: folder, providerOptions: { fast_mode: true } },
    "00000000-0000-4000-8000-000000000001",
    {
      workspaceId: "workspace-1",
      labels: { team: "core", "paseo.parent-agent-id": "someone" },
      metadata: { "alpa.account": "work" },
    },
  );
  const subscribe = vi.fn<AgentSubscriptions["subscribe"]>(async () => ({}) as never);
  const createAgent = vi.fn<BoundCreateAgentCommand>(async (input) => {
    if (input.kind === "session") await input.onAgentReady?.({ id: "from-excerpt" } as never);
    return { snapshot: { id: "from-excerpt" } } as never;
  });
  const onFork = vi.fn(async (_agentId: string) => undefined);
  exposeForkHost({
    agentManager,
    agentStorage,
    agentSubscriptions: { subscribe } as unknown as AgentSubscriptions,
    createAgent,
    logger,
  });
  const host = Reflect.get(globalThis, Symbol.for("paseo.fork.alpa.fork")) as ForkHost;
  const texts = async (agentId: string) =>
    (await agentManager.fetchTimeline(agentId, { limit: 0 })).rows.map(({ item }) =>
      "text" in item ? item.text : `${item.type}:${"status" in item ? item.status : ""}`,
    );
  return { host, store, agentStorage, source, subscribe, createAgent, onFork, texts };
}

test("a fork carries the chat, its settings and its session's copy, and leaves the original alone", async () => {
  const chat = await openChat([user("first"), reply("one"), tool]);
  const before = await chat.agentStorage.get(chat.source.id);

  const fork = await chat.host.copy({
    agentId: chat.source.id,
    title: "Fork: A",
    through: null,
    onFork: chat.onFork,
  });

  expect(fork?.workspaceId).toBe("workspace-1");
  expect(chat.onFork.mock.calls).toEqual([[fork!.agentId]]);
  const record = await chat.agentStorage.get(fork!.agentId);
  expect(record).toMatchObject({
    title: "Fork: A",
    cwd: folder,
    labels: { team: "core" },
    metadata: { "alpa.account": "work" },
    config: { providerOptions: { fast_mode: true } },
    persistence: { sessionId: "source-copy-1" },
  });
  expect(record?.labels).not.toHaveProperty("paseo.parent-agent-id");
  expect((await chat.texts(fork!.agentId)).slice(0, 2)).toEqual(["first", "one"]);
  // The call the copy caught at work ends there, and only there.
  expect((await chat.texts(fork!.agentId)).at(-1)).toBe("tool_call:canceled");
  expect((await chat.texts(chat.source.id)).at(-1)).toBe("tool_call:running");
  expect(await chat.agentStorage.get(chat.source.id)).toEqual(before);
});

test("a fork up to a reply keeps nothing after it", async () => {
  const chat = await openChat([user("first"), reply("one"), user("second"), reply("two")]);

  const fork = await chat.host.copy({
    agentId: chat.source.id,
    title: null,
    through: { messageId: "one" },
    onFork: chat.onFork,
  });

  expect(await chat.texts(fork!.agentId)).toEqual(["first", "one"]);
});

test("nothing is created when the session cannot be copied", async () => {
  const chat = await openChat([user("first"), reply("one")]);
  chat.store.canCopy = false;

  expect(
    await chat.host.copy({
      agentId: chat.source.id,
      title: null,
      through: null,
      onFork: chat.onFork,
    }),
  ).toBeNull();
  expect(chat.onFork).not.toHaveBeenCalled();
  expect(await chat.agentStorage.listAll()).toHaveLength(1);
});

test("without a copy, an agent's fork is a subagent given an excerpt of the chat", async () => {
  const chat = await openChat([user("first"), reply("one")]);
  chat.store.canCopy = false;

  const fork = await chat.host.delegate({
    agentId: chat.source.id,
    title: "Other path",
    task: "Explore",
    onFork: chat.onFork,
  });

  expect(fork).toEqual({ agentId: "from-excerpt", copied: false });
  expect(chat.onFork.mock.calls).toEqual([["from-excerpt"]]);
  expect(chat.createAgent).toHaveBeenCalledWith(
    expect.objectContaining({
      initialPrompt: "Explore",
      workspaceId: "workspace-1",
      labels: { team: "core", "paseo.parent-agent-id": chat.source.id },
      attachments: [expect.objectContaining({ text: expect.stringContaining("first") })],
    }),
  );
});

function rows(...items: AgentTimelineItem[]): AgentTimelineRow[] {
  return items.map((item, index) => ({ seq: index + 1, timestamp: "", item }));
}

test("the cut falls before the prompt that follows the chosen reply", () => {
  const chat = rows(user("a"), reply("one"), tool, user("b"), reply("two"));

  expect(promptAfter(chat, { seq: 2 })).toBe("b");
  expect(promptAfter(chat, { messageId: "two" })).toBeNull();
  expect(() => promptAfter(chat, { seq: 99 })).toThrow("no longer available");
  // A turn no prompt opened follows: cutting there would keep more than what was chosen.
  expect(() => promptAfter(rows(user("a"), reply("one"), reply("two")), { seq: 2 })).toThrow();
});
