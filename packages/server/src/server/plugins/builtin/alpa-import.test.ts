import { afterEach, beforeEach, expect, test } from "vitest";
import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { ensureAgentLoaded } from "../../agent/agent-loading.js";
import { AgentManager } from "../../agent/agent-manager.js";
import type { AgentClient } from "../../agent/agent-sdk-types.js";
import type { StoredAgentRecord } from "../../agent/agent-storage.js";
import { TestAgentStorage as AgentStorage } from "../../test-utils/agent-storage.js";
import {
  FakeRewindSession,
  REWIND_TEST_CAPABILITIES,
} from "../../agent/rewind/test-rewind-session.js";
import { AgentTimeline } from "../../agent/timeline/index.js";
import { ScheduleService } from "../../schedule/service.js";
import { exposeImportHost } from "./alpa-import.js";

const AGENT = "00000000-0000-4000-8000-000000000001";

interface Host {
  write(agentId: string, entries: object[]): Promise<number>;
  save(record: StoredAgentRecord): Promise<void>;
  head(agentId: string): Promise<number | null>;
  exclusive<T>(agentId: string, operation: () => Promise<T>): Promise<T>;
  isBusy(agentId: string): boolean;
  remove(agentId: string): Promise<void>;
  removeStored(agentId: string): Promise<void>;
  beforeOpen(run: (agentId: string) => Promise<void>): () => void;
  createPausedSchedule(input: object): Promise<string>;
  findSchedule(mark: string): Promise<string | null>;
  finishSchedule(mark: string, own: object): Promise<void>;
}

let folder: string;
let stop = () => {};
beforeEach(async () => {
  folder = await createTempDir("alpa-import-");
});
afterEach(async () => {
  stop();
  await removeTempDir(folder);
});

async function start() {
  const logger = createTestLogger();
  const client: AgentClient = {
    provider: "claude",
    capabilities: REWIND_TEST_CAPABILITIES,
    createSession: async () => new FakeRewindSession(),
    resumeSession: async () => new FakeRewindSession(),
    fetchCatalog: async () => ({ models: [], modes: [] }),
    isAvailable: async () => true,
  };
  const agentStorage = new AgentStorage(folder, logger);
  const timeline = new AgentTimeline();
  const agentManager = new AgentManager({
    clients: { claude: client },
    logger,
    registry: agentStorage,
    timeline,
  });
  const scheduleService = new ScheduleService({
    paseoHome: folder,
    logger,
    agentManager,
    agentStorage,
  } as ConstructorParameters<typeof ScheduleService>[0]);
  // The workspaces and projects take no part here.
  exposeImportHost({ agentManager, agentStorage, timeline, scheduleService, logger } as Parameters<
    typeof exposeImportHost
  >[0]);
  const host = Reflect.get(globalThis, Symbol.for("paseo.fork.alpa.import")) as Host;
  stop = host.beforeOpen(async () => {});
  const at = "2026-12-01T10:00:00.000Z";
  const bring = async () => {
    await host.write(AGENT, [{ item: { type: "user_message", text: "Hello" }, timestamp: at }]);
    await host.save({
      id: AGENT,
      provider: "claude",
      cwd: folder,
      createdAt: at,
      updatedAt: at,
      labels: {},
      metadata: {},
      lastStatus: "closed",
    });
  };
  await bring();
  const open = () => ensureAgentLoaded(AGENT, { agentManager, agentStorage, logger });
  return { host, bring, open, scheduleService, agentStorage };
}

test("a chat asked for while the import removes it is refused, not half opened", async () => {
  const { host, open, agentStorage } = await start();
  const opened: string[] = [];
  const asked = await host.exclusive(AGENT, async () => {
    const opening = open().then(
      () => opened.push("open"),
      (error: Error) => opened.push(error.message),
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(host.isBusy(AGENT)).toBe(false);
    expect(opened).toEqual([]);
    await host.removeStored(AGENT);
    return { opening };
  });
  await asked.opening;
  expect(opened).toEqual([`Agent not found: ${AGENT}`]);
  expect(await agentStorage.get(AGENT)).toBeNull();
  expect(await host.head(AGENT)).toBeNull();
});

test.each(["remove", "removeStored"] as const)(
  "a chat taken back by %s can be brought again",
  async (take) => {
    const { host, bring, agentStorage } = await start();
    await host[take](AGENT);
    await bring();
    expect(await agentStorage.get(AGENT)).toMatchObject({ id: AGENT });
  },
);

test("a chat the user deleted can be brought again once the import is undone", async () => {
  const { host, bring, agentStorage } = await start();
  await agentStorage.remove(AGENT);
  await host.removeStored(AGENT);
  await bring();
  expect(await agentStorage.get(AGENT)).toMatchObject({ id: AGENT });
});

test("a chat open here is busy, so the import leaves it", async () => {
  const { host, open } = await start();
  await open();
  expect(await host.exclusive(AGENT, async () => host.isBusy(AGENT))).toBe(true);
});

test("a schedule being imported is told by its mark, never by its cadence", async () => {
  const { host, scheduleService } = await start();
  const target = { type: "new-agent", config: { provider: "claude", cwd: folder } } as const;
  const leapDay = { type: "cron", expression: "0 0 29 2 *" } as const;
  const mine = await scheduleService.create({
    name: "Leap day",
    prompt: "Say hello",
    cadence: leapDay,
    target,
  });
  const limits = { maxRuns: null, expiresAt: null };
  const made = await host.createPausedSchedule({
    mark: "a1pa-import:1",
    prompt: "Look",
    target,
    ...limits,
  });
  expect(await host.findSchedule("a1pa-import:1")).toBe(made);
  const own = { name: "ci", cadence: { type: "every", everyMs: 600_000 } };
  await host.finishSchedule("a1pa-import:1", own);
  // Told again after a cut, it changes nothing more.
  await host.finishSchedule("a1pa-import:1", { ...own, name: "again" });

  const all = await scheduleService.list();
  expect(all.find(({ id }) => id === mine.id)).toMatchObject({
    name: "Leap day",
    status: "active",
    cadence: leapDay,
  });
  expect(all.find(({ id }) => id === made)).toMatchObject({ ...own, status: "paused" });
});
