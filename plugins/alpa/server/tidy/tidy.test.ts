import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AgentManager } from "../../../../packages/server/src/server/agent/agent-manager.js";
import {
  AgentStorage,
  agentStorageSchema,
} from "../../../../packages/server/src/server/agent/agent-storage.js";
import {
  createStoredAgentTimeline,
  timelineSchema,
} from "../../../../packages/server/src/server/agent/timeline/index.js";
import {
  openDaemonDatabase,
  type DaemonDatabase,
} from "../../../../packages/server/src/server/database/index.js";
import { exposeImportHost } from "../../../../packages/server/src/server/plugins/builtin/alpa-import.js";
import { exposeTidyHost } from "../../../../packages/server/src/server/plugins/builtin/alpa-tidy.js";
import { createTestLogger } from "../../../../packages/server/src/test-utils/test-logger.js";
import { IMPORT_KEY } from "../../shared/import/contracts.js";
import { ImageStore } from "../images/store.js";
import { tidyHost, type Schedule, type StoredAgent, type Workspace } from "./host.js";
import { ARCHIVE_AFTER_MS, TidyRuntime } from "./runtime.js";
import { TidyStore } from "./store.js";

// Real files: a disk busy with a build answers late, and that is no failure.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const DAY = 86_400_000;
const START = Date.parse("2026-12-01T10:00:00.000Z");
const PARENT = "00000000-0000-4000-8000-000000000001";
const CHILD = "00000000-0000-4000-8000-000000000002";
const GRANDCHILD = "00000000-0000-4000-8000-000000000003";
const SESSION = "11111111-1111-4111-8111-111111111111";
const THEIRS = "22222222-2222-4222-8222-222222222222";

/** Paseo's real store, history and lifecycle; its workspaces and schedules are lists. */
let home: string;
let database: DaemonDatabase;
let storage: AgentStorage;
let timeline: ReturnType<typeof createStoredAgentTimeline>;
let workspaces: Workspace[];
let schedules: Schedule[];
let days: number;
let now: number;
/** Runs just before an agent is held, once it was judged. */
let meanwhile: ((agentId: string) => Promise<void>) | null;
let tidy: TidyRuntime;
let images: ImageStore;
let isHeld: boolean;
const cli = (name: string, ...parts: string[]) => path.join(home, name, ...parts);

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "alpa-tidy-"));
  const logger = createTestLogger();
  database = openDaemonDatabase({
    path: path.join(home, "paseo.db"),
    modules: [timelineSchema, agentStorageSchema],
    logger,
  });
  timeline = createStoredAgentTimeline(database);
  storage = new AgentStorage(path.join(home, "agents"), logger, { database });
  [workspaces, schedules, days, now, meanwhile] = [[], [], 7, START, null];
  const agentManager = new AgentManager({ clients: {}, logger, registry: storage, timeline });
  const services = {
    agentManager,
    agentStorage: storage,
    timeline,
    database,
    logger,
    workspaceRegistry: {
      listAll: async () => workspaces,
      get: async (id: string) => workspaces.find((one) => one.workspaceId === id) ?? null,
    },
    scheduleService: { list: async () => schedules },
    getClient: () => undefined,
  };
  exposeImportHost(services as unknown as Parameters<typeof exposeImportHost>[0]);
  exposeTidyHost(services as unknown as Parameters<typeof exposeTidyHost>[0]);
  images = new ImageStore(home);
  isHeld = false;
  tidy = newRuntime();
});
afterEach(async () => {
  await tidy.stop();
  database.close();
  await rm(home, { recursive: true, force: true });
});

function newRuntime(): TidyRuntime {
  return new TidyRuntime({
    host: () => {
      const host = tidyHost();
      return {
        ...host,
        exclusive: async (agentId, operation) => {
          await meanwhile?.(agentId);
          return host.exclusive(agentId, operation);
        },
      };
    },
    store: new TidyStore(home),
    home,
    cliHomes: { claude: cli("claude"), codex: cli("codex"), antigravity: cli("agy") },
    readDeleteAfter: async () => days,
    forgetImages: (agentId) => images.forget(agentId),
    isHeld: async () => isHeld,
    now: () => now,
  });
}

const at = (time: number) => new Date(time).toISOString();

async function agent(id: string, change: Partial<StoredAgent> = {}): Promise<void> {
  const history = Array.from({ length: 40 }, (_, i) => ({
    item: {
      type: "assistant_message",
      text: "word ".repeat(400),
      messageId: `reply-${i}`,
    } as const,
    timestamp: at(START),
  }));
  await timeline.importHistory({ agentId: id }, history);
  await storage.upsert({
    id,
    provider: "claude",
    cwd: home,
    createdAt: at(START),
    updatedAt: at(START),
    labels: id === PARENT ? {} : { "paseo.parent-agent-id": PARENT },
    metadata: {},
    lastStatus: "closed",
    title: id,
    ...change,
  } as Parameters<AgentStorage["upsert"]>[0]);
}

async function write(agentId: string): Promise<void> {
  const item = { type: "user_message", text: "Go on", clientMessageId: "msg-1" } as const;
  await timeline.append({ agentId }, [{ item, timestamp: at(now) }]);
}

async function passAt(time: number): Promise<void> {
  now = time;
  await tidy.pass();
}

/** `here`, `away` or `gone`. */
async function stateOf(id: string): Promise<string> {
  const record = await storage.get(id);
  if (!record) return "gone";
  return record.archivedAt ? "away" : "here";
}

async function put(file: string, text = "x".repeat(5_000)): Promise<string> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
  return file;
}

const session = (sessionId: string) => ({ provider: "claude", sessionId, nativeHandle: sessionId });

test("a finished subagent is put away, then deleted with its rows, its session and their space", async () => {
  const mine = await put(cli("claude", "projects", "some-project", `${SESSION}.jsonl`));
  const inside = await put(
    cli("claude", "projects", "some-project", SESSION, "subagents", "a.jsonl"),
  );
  const other = await put(cli("claude", "projects", "some-project", `${THEIRS}.jsonl`));
  await agent(PARENT);
  await agent(CHILD, { persistence: session(SESSION) });

  await passAt(START + ARCHIVE_AFTER_MS - 1);
  expect(await stateOf(CHILD)).toBe("here");
  await passAt(START + ARCHIVE_AFTER_MS);
  expect(await stateOf(CHILD)).toBe("away");
  const putAwayAt = Date.parse((await storage.get(CHILD))!.archivedAt!);
  expect(await tidy.look()).toMatchObject({
    archived: [{ agentId: CHILD, deletesAt: putAwayAt + 7 * DAY }],
    coming: { chats: 1, at: putAwayAt + 7 * DAY },
    last: null,
  });

  await passAt(putAwayAt + 7 * DAY - 1);
  expect(await stateOf(CHILD)).toBe("away");
  const pages = () =>
    database.read((sql) => sql.get<{ page_count: number }>("PRAGMA page_count"))!.page_count;
  const before = pages();
  await passAt(putAwayAt + 7 * DAY);
  expect(await stateOf(CHILD)).toBe("gone");
  expect(await timeline.describe({ agentId: CHILD })).toBeNull();
  expect([mine, inside, other].map((file) => existsSync(file))).toEqual([false, false, true]);
  expect(await stateOf(PARENT)).toBe("here");
  const { archived, last } = await tidy.look();
  expect(archived).toEqual([]);
  expect(pages()).toBeLessThan(before);
  expect(last).toEqual({ at: now, chats: 1, bytes: 10_000 + (before - pages()) * 4096 });
});

const question = {
  question: { text: "Which?", context: "", choices: [], multiple: false, blocks: true },
  answer: null,
  dismissed: false,
};

test.each<[string, () => Promise<void>]>([
  ["the user wrote in it", () => write(CHILD)],
  [
    "a wake-up writes to it",
    async () => {
      schedules = [{ id: "s", status: "paused", target: { type: "agent", agentId: CHILD } }];
    },
  ],
  [
    "its own workspace is pinned",
    async () => {
      workspaces = [{ workspaceId: "w", kind: "directory", pinnedAt: at(START), archivedAt: null }];
      await agent(CHILD, { workspaceId: "w" });
    },
  ],
  [
    "it waits for an answer",
    async () => {
      const sets = [{ id: "q", askedAt: START, questions: [question], next: null }];
      const chats = { [CHILD]: { workspaceId: null, sets, automatic: [] } };
      const text = JSON.stringify({ version: 1, chats, outbox: [] });
      await put(path.join(home, "alpa", "decisions.json"), text);
    },
  ],
  [
    "it is open in a tab",
    () =>
      agent(CHILD, {
        labels: { "paseo.parent-agent-id": PARENT, "paseo.open-agent-tab.phone": "true" },
      }),
  ],
  [
    "one it launched stays",
    async () => {
      await agent(GRANDCHILD, { labels: { "paseo.parent-agent-id": CHILD } });
      await write(GRANDCHILD);
    },
  ],
])("nothing is put away nor deleted when %s", async (_, change) => {
  await agent(PARENT);
  await agent(CHILD);
  await change();
  await passAt(START + 60 * DAY);
  expect(await stateOf(CHILD)).toBe("here");
  // Put away by hand, it still is not deleted.
  await storage.upsert({ ...(await storage.get(CHILD))!, archivedAt: at(START) });
  await passAt(START + 120 * DAY);
  expect(await stateOf(CHILD)).toBe("away");
});

test("a message that comes once a conversation was judged keeps it, with its history", async () => {
  await agent(PARENT);
  await agent(CHILD, { archivedAt: at(START) });
  meanwhile = write;
  await passAt(START + 8 * DAY);
  expect(await stateOf(CHILD)).toBe("away");
  expect((await timeline.describe({ agentId: CHILD }))?.seq).toBe(41);
});

test("one that failed, and one the user brought back, stay in the list until they work again", async () => {
  await agent(PARENT);
  await agent(CHILD, { requiresAttention: true, attentionReason: "error" });
  await agent(GRANDCHILD, { lastSettledTurnId: "turn-1" });
  await passAt(START + DAY);
  expect([await stateOf(CHILD), await stateOf(GRANDCHILD)]).toEqual(["here", "away"]);

  await tidy.restore(GRANDCHILD);
  await passAt(Date.now() + DAY);
  expect(await stateOf(GRANDCHILD)).toBe("here");
  await storage.upsert({ ...(await storage.get(GRANDCHILD))!, lastSettledTurnId: "turn-2" });
  await passAt(Date.now() + 2 * DAY);
  expect(await stateOf(GRANDCHILD)).toBe("away");
});

test("of what came from a1pa, only what it had put away goes, and never a1pa's own session", async () => {
  const theirs = await put(cli("claude", "projects", "p", `${THEIRS}.jsonl`));
  const copy = await put(cli("claude", "projects", "p", `${SESSION}.jsonl`));
  const imported = (change: object) => ({
    [IMPORT_KEY]: {
      id: "x",
      pages: 1,
      context: "session",
      session: { cli: "claude", id: THEIRS, home: cli("claude") },
      first: "waiting",
      importedAt: START,
      open: false,
      ...change,
    },
  });
  const old = at(START - 90 * DAY);
  const ended = { updatedAt: old, archivedAt: old };
  await agent(PARENT);
  await agent(CHILD, {
    ...ended,
    metadata: imported({ first: "done" }),
    persistence: session(SESSION),
  });
  const [pending, unseen] = ["4", "5"].map((end) => GRANDCHILD.replace(/3$/u, end));
  await agent(pending!, { ...ended, metadata: imported({ open: true }) });
  await agent(unseen!, { updatedAt: old, metadata: imported({}) });
  // One that runs on a1pa's session itself, whatever led to it.
  await agent(GRANDCHILD, { ...ended, metadata: imported({}), persistence: session(THEIRS) });

  await passAt(START + 7 * DAY - 1);
  expect(await stateOf(CHILD)).toBe("away");
  await passAt(START + 7 * DAY);
  expect(await stateOf(CHILD)).toBe("gone");
  expect(await stateOf(pending!)).toBe("away");
  expect(await stateOf(unseen!)).toBe("here");
  expect([existsSync(copy), existsSync(theirs)]).toEqual([false, true]);
});

test("nothing is deleted when the user chose never, nor a session Paseo did not make", async () => {
  const theirs = await put(cli("claude", "projects", "p", `${SESSION}.jsonl`));
  await agent(PARENT);
  await agent(CHILD, { archivedAt: at(START), persistence: session(SESSION) });
  await tidy.openedForeign(CHILD);
  days = 0;
  await passAt(START + 400 * DAY);
  expect(await stateOf(CHILD)).toBe("away");
  days = 30;
  await passAt(START + 400 * DAY);
  expect(await stateOf(CHILD)).toBe("gone");
  expect(existsSync(theirs)).toBe(true);
});

test("a session its CLI would not delete is asked again by the next pass", async () => {
  await agent(PARENT);
  const persistence = { provider: "codex", sessionId: SESSION, nativeHandle: SESSION };
  await agent(CHILD, { provider: "codex", archivedAt: at(START), persistence });
  await passAt(START + 8 * DAY);
  expect(await stateOf(CHILD)).toBe("gone");
  const saved = JSON.parse(await readFile(path.join(home, "alpa", "tidy.json"), "utf8"));
  expect(saved.sessions).toEqual([{ provider: "codex", id: SESSION, tries: 1 }]);
});

test("the images only a deleted conversation showed go with it, and count", async () => {
  const png = (size: number) =>
    Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(size)]);
  await agent(PARENT);
  await agent(CHILD, { archivedAt: at(START) });
  const own = await images.keep(CHILD, png(50_000));
  const shared = await images.keep(CHILD, png(60_000));
  await images.keep(PARENT, png(60_000));
  const pages = () =>
    database.read((sql) => sql.get<{ page_count: number }>("PRAGMA page_count"))!.page_count;
  const before = pages();
  await passAt(START + 8 * DAY);
  expect([existsSync(own!), existsSync(shared!)]).toEqual([false, true]);
  const { last } = await tidy.look();
  expect(last?.bytes).toBe(50_008 + (before - pages()) * 4096);
});

test("nothing goes while the user has yet to see how the move from a1pa ended", async () => {
  await agent(PARENT);
  await agent(CHILD, { archivedAt: at(START) });
  isHeld = true;
  await passAt(START + 60 * DAY);
  expect(await stateOf(CHILD)).toBe("away");
  isHeld = false;
  await passAt(START + 60 * DAY);
  expect(await stateOf(CHILD)).toBe("gone");
});
