import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type {
  AgentToolContext,
  AgentToolDefinition,
  PluginNotificationSendInput,
  PluginServerContext,
} from "@getpaseo/plugin/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentTimelineItem } from "../../../../packages/server/src/server/agent/agent-sdk-types.js";
import { timelineSchema } from "../../../../packages/server/src/server/agent/timeline/index.js";
import { SqliteTimelineBackend } from "../../../../packages/server/src/server/agent/timeline/internal/sqlite-backend.js";
import {
  openDaemonDatabase,
  type DaemonDatabase,
} from "../../../../packages/server/src/server/database/index.js";
import { createTestLogger } from "../../../../packages/server/src/test-utils/test-logger.js";
import type { GoalsState } from "../../shared/goal/contracts.js";
import { readGoalMessage } from "../../shared/goal/message.js";
import { REVIEW_KEY } from "../../shared/review/contracts.js";
import { readReport } from "../../shared/review/report.js";
import { answerIsAsking, questionClosed } from "../decisions/blocking.js";
import { contributeStart } from "../start.js";
import { contributeGoal } from "./feature.js";
import { followGoal, pauseGoals, takeGoal } from "./for-switch.js";

// Real files: a disk busy with a build answers late, and that is no failure.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

type Paseo = AgentToolContext["paseo"];
type Handler = (input: object, context: object) => unknown;

const CHAT = "chat";
const shell = (command: string): AgentTimelineItem => ({
  type: "tool_call",
  callId: randomUUID(),
  name: "Bash",
  status: "completed",
  error: null,
  detail: { type: "shell", command, output: "42 passed" },
});
const edit = (filePath: string): AgentTimelineItem => ({
  type: "tool_call",
  callId: randomUUID(),
  name: "Edit",
  status: "completed",
  error: null,
  detail: { type: "edit", filePath, oldString: "a", newString: "b" },
});

/** Work the hooks do not wait for. The limit only counts on a machine that is overloaded. */
const until = (check: () => void) => vi.waitFor(check, { timeout: 4_000, interval: 5 });

let home: string;
let database: DaemonDatabase;
let host: ReturnType<typeof createHost>;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "alpa-goal-"));
  vi.stubEnv("PASEO_HOME", home);
  database = openDaemonDatabase({
    path: path.join(home, "paseo.db"),
    modules: [timelineSchema],
    logger: createTestLogger(),
  });
  host = createHost(new SqliteTimelineBackend(database));
});
afterEach(async () => {
  await host.stop();
  vi.unstubAllEnvs();
  answerIsAsking(() => false);
  database.close();
  // A write may still be under way in the folder.
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 10 });
});

/** One chat, the reviewers it gets, and Paseo's queue: it takes an id once. */
function createHost(timeline: SqliteTimelineBackend) {
  const agent = {
    id: CHAT,
    provider: "claude",
    model: "opus",
    cwd: "/project",
    title: "Chat",
    workspaceId: null,
    background: false,
    status: "idle",
    archivedAt: null,
    currentModeId: "default",
    metadata: {} as Record<string, unknown>,
    backgroundWork: { count: 0 },
    waitingOn: 0,
  };
  const scope = { agentId: CHAT };
  timeline.create(scope, {});
  const append = (item: AgentTimelineItem) =>
    void timeline.append(scope, [{ item, timestamp: new Date().toISOString(), turnId }]);
  let turnId = "turn-0";
  let turns = 0;
  const queue: { id: string; text: string }[] = [];
  const taken = new Set<string>();
  const received: string[] = [];
  const notified: PluginNotificationSendInput[] = [];
  const rows: { kind: string; data: Record<string, unknown> }[] = [];
  const reviewers: { id: string; prompt: string; replies: string[]; archived: boolean }[] = [];
  let hooks = new Map<string, Handler[]>();
  let handlers = new Map<string, Handler>();
  let tools: AgentToolDefinition[] = [];
  let state: GoalsState = { goals: [], reviews: [] };
  let settings: object = { model: null, rounds: 1 };
  let cleanups: (() => void)[] = [];

  const fire = (name: string, payload: object) =>
    Promise.all((hooks.get(name) ?? []).map((hook) => hook(payload, { paseo })));
  async function begin(id: string, text: string) {
    turnId = `turn-${++turns}`;
    agent.status = "running";
    append({ type: "user_message", text, clientMessageId: id, messageId: id });
    await fire("agent.turn.before", { agent, turnId });
  }
  const chat = {
    current: () => agent,
    refresh: async () => ({ agent }),
    async send(text: string, { messageId }: { messageId: string }) {
      if (taken.has(messageId)) return;
      taken.add(messageId);
      received.push(text);
      if (agent.status === "running") queue.push({ id: messageId, text });
      else await begin(messageId, text);
    },
    queue: { list: async () => ({ held: false, items: queue }), promote: async () => undefined },
    timeline: { append: async (row: (typeof rows)[number]) => void rows.push(row) },
  };
  const reviewerHandle = (id: string) => {
    const reviewer = reviewers.find((candidate) => candidate.id === id)!;
    return {
      archive: async () => void (reviewer.archived = true),
      send: async (text: string) => void (reviewer.prompt = text),
      timeline: {
        refetch: async () => ({
          entries: reviewer.replies.map((text) => ({ item: { type: "assistant_message", text } })),
        }),
      },
    };
  };
  const paseo = {
    agents: {
      ref: (id: string) => (id === CHAT ? chat : reviewerHandle(id)),
      async create({ agentId, prompt }: { agentId: string; prompt: string }) {
        reviewers.push({ id: agentId, prompt, replies: [], archived: false });
        return reviewerHandle(agentId);
      },
    },
    providers: { snapshot: async () => ({ entries: [] }) },
    config: { get: async () => ({ config: { providers: {} } }) },
  } as unknown as Paseo;

  async function start() {
    for (const cleanup of cleanups) cleanup();
    hooks = new Map();
    handlers = new Map();
    const server = {
      registerSettings: () => ({ read: async () => ({ status: "ready", values: settings }) }),
      addHook: (name: string, hook: Handler) =>
        void hooks.set(name, [...(hooks.get(name) ?? []), hook]),
      handle: ({ name }: { name: string }, handler: Handler) => void handlers.set(name, handler),
      notifications: { send: async (input: PluginNotificationSendInput) => notified.push(input) },
    } as unknown as PluginServerContext;
    cleanups = [contributeGoal(server), contributeStart(server)] as (() => void)[];
    const opened = (await fire("agent.open.before", {
      request: { background: false, capabilities: { tools: true }, tools: [] },
    })) as { tools: AgentToolDefinition[] }[];
    ({ tools } = opened[0]!);
    await handlers.get("goal.follow")!({}, { push: (next: GoalsState) => (state = next) });
    await call("daemon.started", {});
  }
  const call = (name: string, input: object) =>
    handlers.get(name)!({ agentId: CHAT, ...input }, { paseo }) as Promise<unknown>;
  const reviewer = async () => {
    await until(() => expect(reviewers.at(-1)?.archived).toBe(false));
    return reviewers.at(-1)!;
  };

  return {
    agent,
    paseo,
    received,
    reviewers,
    notified,
    rows,
    queue,
    start,
    call,
    reviewer,
    goal: () => state.goals[0],
    reviews: () => state.reviews,
    set: (objective: string) => call("goal.set", { objective }),
    configure: (values: object) => (settings = { ...settings, ...values }),
    tool: (input: object) => tools[0]!.execute(input, { agent, paseo } as never),
    userWrites: (text: string) => begin(randomUUID(), text),
    async turnEnds(items: AgentTimelineItem[] = [], outcome: object = { kind: "completed" }) {
      for (const item of items) append(item);
      append({ type: "assistant_message", text: "Done.", messageId: randomUUID() });
      agent.status = "idle";
      const next = queue.shift();
      const ended = { agent, turnId, outcome };
      if (next) await begin(next.id, next.text);
      await fire("agent.turn.after", ended);
    },
    async reviewerEnds(reply: string | object, outcome: object = { kind: "completed" }) {
      const { id, replies } = await reviewer();
      replies.push(typeof reply === "string" ? reply : JSON.stringify(reply));
      await fire("agent.turn.after", {
        agent: { id, provider: "claude", background: true, metadata: {} },
        outcome,
      });
    },
    stop: async () => {
      for (const cleanup of cleanups) cleanup();
      // What it was writing is on disk before the folder goes.
      await call("goal.stop", {});
    },
  };
}

const more = { verdict: "continue", reason: "No test ran.", next_step: "Run the tests." };
const last = () => readGoalMessage(host.received.at(-1)!);

test("a goal goes on turn after turn until a fresh reviewer finds it met", async () => {
  await host.start();
  await host.set("Make the tests pass");
  expect(last()).toEqual({ kind: "set", objective: "Make the tests pass" });
  await host.turnEnds([edit("a.ts")]);
  expect((await host.reviewer()).prompt).toContain("Make the tests pass");
  await host.reviewerEnds(more);
  await until(() => expect(host.received).toHaveLength(2));
  expect(last()).toMatchObject({
    kind: "continue",
    reason: "No test ran.",
    next: "Run the tests.",
  });

  await host.turnEnds([shell("npm test")]);
  expect((await host.reviewer()).prompt).toContain("42 passed");
  await host.reviewerEnds('Here:\n```json\n{"verdict":"done","reason":"42 passed"}\n```');
  await until(() => expect(host.goal()).toBeUndefined());
  await until(() => expect(host.notified).toMatchObject([{ body: "42 passed" }]));
  expect(host.rows).toMatchObject([{ kind: "goal-verdict", data: { result: "met", turns: 2 } }]);
  expect(host.reviewers.map(({ archived }) => archived)).toEqual([true, true]);
  expect(host.received).toHaveLength(2);
});

test("nothing is sent over a failed turn, a stopped one or a question that blocks", async () => {
  await host.start();
  await host.set("Ship it");
  await host.turnEnds([], { kind: "failed", error: { message: "overloaded" } });
  await until(() => expect(host.goal()).toMatchObject({ step: "failed" }));

  answerIsAsking(() => true);
  await host.userWrites("Go on");
  await host.turnEnds();
  await until(() => expect(host.goal()).toMatchObject({ step: "asking" }));
  await host.call("goal.resume", {});
  expect(host.received).toHaveLength(1);
  answerIsAsking(() => false);
  questionClosed({ agents: undefined } as never, "another chat");
  expect(host.reviewers).toEqual([]);

  await host.userWrites("Yes");
  await host.turnEnds([], { kind: "canceled", reason: "interrupted" });
  await until(() => expect(host.goal()).toMatchObject({ state: "paused" }));
  expect(host.reviewers).toEqual([]);
  expect(host.received).toHaveLength(1);
});

test("what the user writes goes first, and takes the place of a review at work", async () => {
  await host.start();
  await host.set("Ship it");
  await host.turnEnds();
  const reviewer = await host.reviewer();
  await host.userWrites("Also the docs");
  await until(() => expect(reviewer.archived).toBe(true));
  expect(host.received).toHaveLength(1);

  host.queue.push({ id: "theirs", text: "And the changelog" });
  await host.turnEnds();
  await until(() => expect(host.goal()).toMatchObject({ turns: 2, step: "working" }));
  expect(host.reviewers).toHaveLength(1);
});

test("the user pauses, resumes, limits and stops it", async () => {
  await host.start();
  await host.set("Ship it");
  await host.turnEnds();
  const reviewer = await host.reviewer();
  await host.call("goal.pause", {});
  await until(() => expect(reviewer.archived).toBe(true));
  expect(host.received).toHaveLength(1);

  await host.call("goal.limit", { maxTurns: 1 });
  await host.call("goal.resume", {});
  expect(last()).toMatchObject({ kind: "resumed" });
  await host.turnEnds();
  await host.reviewerEnds(more);
  await until(() => expect(host.goal()).toMatchObject({ state: "paused", limited: true }));
  expect(host.received).toHaveLength(2);
  await host.call("goal.stop", {});
  expect(host.goal()).toBeUndefined();
});

test("a blocked goal waits for the user's words, whatever else starts a turn", async () => {
  await host.start();
  await host.set("Ship it");
  await host.turnEnds();
  await host.reviewerEnds({ verdict: "blocked", reason: "It needs a token." });
  await until(() => expect(host.goal()).toMatchObject({ state: "blocked" }));
  await until(() => expect(host.notified).toHaveLength(1));
  await host.userWrites("Here it is");
  await until(() => expect(host.goal()).toMatchObject({ state: "on" }));
});

test("work left in the background is waited for, only while there is some", async () => {
  await host.start();
  await host.set("Build it");
  host.agent.backgroundWork.count = 1;
  await host.turnEnds();
  await host.reviewerEnds({ verdict: "wait", reason: "The build runs." });
  await until(() => expect(host.goal()).toMatchObject({ step: "waiting" }));
  host.agent.backgroundWork.count = 0;
  await host.userWrites("So?");
  await host.turnEnds();
  await host.reviewerEnds({ verdict: "wait", reason: "Nothing runs." });
  await until(() => expect(host.received).toHaveLength(2));
});

test("the agent sets it for the user, and its word stands when no reviewer can answer", async () => {
  await host.start();
  await host.userWrites("Keep going until it ships");
  expect(await host.tool({ objective: "Ship it" })).toMatchObject({
    text: expect.stringContaining("Goal set"),
  });
  await host.tool({ status: "complete", reason: "Shipped." });
  await host.turnEnds();
  await host.reviewerEnds("", { kind: "failed", error: { message: "invalid_request_error" } });
  await until(() => expect(host.rows).toMatchObject([{ data: { result: "met" } }]));
});

test("a reviewer cut by a limit is waited for: the accounts ask it again", async () => {
  await host.start();
  await host.set("Ship it");
  await host.turnEnds();
  const limit = "You've hit your session limit · resets 3pm";
  await host.reviewerEnds("", { kind: "failed", error: { message: limit } });
  await until(() => expect(host.goal()).toMatchObject({ step: "delayed", reason: limit }));
  await host.reviewerEnds(more);
  await until(() => expect(host.received).toHaveLength(2));
  expect(host.reviewers).toHaveLength(1);
});

test("a restart of the daemon goes on with the check it cut, and leaves a failed turn alone", async () => {
  await host.start();
  await host.set("Ship it");
  await host.turnEnds();
  const cut = await host.reviewer();
  await until(() => expect(host.goal()).toMatchObject({ step: "checking" }));
  await host.start();
  await until(() => expect(host.reviewers).toHaveLength(2));
  expect(cut.archived).toBe(true);
  await host.reviewerEnds(more);
  await until(() => expect(host.received).toHaveLength(2));
  await host.turnEnds([], { kind: "failed", error: { message: "overloaded" } });
  await until(() => expect(host.goal()).toMatchObject({ step: "failed" }));
  // Answered once what came before is on disk.
  await host.call("goal.limit", { maxTurns: 9 });
  await host.start();
  expect(host.goal()).toMatchObject({ step: "failed", turns: 1 });
  expect(host.reviewers).toHaveLength(2);
});

test("a turn that changed files is reviewed once, and its answer is not", async () => {
  await host.start();
  await host.userWrites("Look at it");
  await host.turnEnds([edit("a.ts")]);
  host.agent.metadata[REVIEW_KEY] = true;
  await host.userWrites("What does it say?");
  await host.turnEnds([shell("git status && cat a.ts | head -5")]);
  expect(host.reviewers).toEqual([]);

  await host.userWrites("Rename it");
  await host.turnEnds([edit("b.ts"), shell("npm test")]);
  const { prompt } = await host.reviewer();
  expect(prompt).toContain("Rename it");
  expect(prompt).toContain("b.ts");
  expect(prompt).not.toContain("What does it say?");
  await host.reviewerEnds("1. **b.ts:3** wrong\n   1. detail\n2. untested");
  await until(() => expect(host.received).toHaveLength(1));
  expect(readReport(host.received[0]!)).toMatchObject({ findings: 2, model: "opus" });
  await host.turnEnds([edit("b.ts")]);
  await until(() => expect(host.reviews()).toEqual([]));

  await host.userWrites("And the rest");
  await host.turnEnds([edit("c.ts")]);
  await host.reviewerEnds("No findings.\n\n1. checked b.ts");
  await until(() =>
    expect(host.rows).toMatchObject([{ kind: "review-done", data: { result: "clean" } }]),
  );
  expect(host.reviewers).toHaveLength(2);
});

test("as many reviews of a request as the user allows, and a stopped turn has none", async () => {
  host.configure({ rounds: 2 });
  host.agent.metadata[REVIEW_KEY] = true;
  await host.start();
  await host.userWrites("Rename it");
  await host.turnEnds([edit("b.ts")]);
  for (const count of [1, 2]) {
    await host.reviewerEnds("1. wrong");
    await until(() => expect(host.received).toHaveLength(count));
    await host.turnEnds([edit("b.ts")]);
  }
  await host.userWrites("Again");
  await host.turnEnds([edit("b.ts")], { kind: "canceled", reason: "interrupted" });
  expect(host.reviewers).toHaveLength(2);
});

test("a goal's turns are reviewed together, once it is met", async () => {
  host.agent.metadata[REVIEW_KEY] = true;
  await host.start();
  await host.set("Ship it");
  await host.turnEnds([edit("a.ts")]);
  await host.reviewerEnds(more);
  await until(() => expect(host.received).toHaveLength(2));
  await host.turnEnds([edit("b.ts")]);
  await host.reviewerEnds({ verdict: "done", reason: "Shipped." });
  await until(() => expect(host.reviewers).toHaveLength(3));
  const { prompt } = host.reviewers[2]!;
  expect(prompt).toContain("a.ts");
  expect(prompt).toContain("b.ts");
  await host.reviewerEnds("1. wrong");
  await until(() => expect(host.received).toHaveLength(3));
});

test("a goal brought from a1pa waits for the turn that goes on, a restart included", async () => {
  await host.start();
  await host.userWrites("Ship it");
  await host.turnEnds([edit("a.ts")]);
  const goal = { objective: "Ship it", state: "on", reason: null } as const;
  expect(await takeGoal(host.paseo, host.agent.id, goal, "move")).toBe(true);
  await host.call("goal.limit", { maxTurns: 9 });
  await host.start();
  expect(await takeGoal(host.paseo, host.agent.id, goal, "move")).toBe(true);
  expect(host.goal()).toMatchObject({ step: "waiting", maxTurns: 9 });
  expect([...host.received, ...host.reviewers]).toEqual([]);

  await host.userWrites("Go on");
  expect(await takeGoal(host.paseo, host.agent.id, goal, "move")).toBe(false);
  await host.turnEnds();
  await host.reviewerEnds(more);
  await until(() => expect(host.received).toHaveLength(1));
  expect(host.goal()).toMatchObject({ turns: 1 });

  await pauseGoals([host.agent.id]);
  await host.turnEnds();
  expect(host.goal()).toMatchObject({ state: "paused" });
  const next = { ...goal, objective: "Ship 2" };
  expect(await takeGoal(host.paseo, host.agent.id, next, "again")).toBe(true);
  expect(host.goal()).toMatchObject({ state: "on", objective: "Ship 2", turns: 1 });
  await followGoal(host.paseo, host.agent.id);
  expect((await host.reviewer()).prompt).toContain("Ship 2");
  expect(host.received).toHaveLength(1);
});

test("a goal brought from a1pa that is met or stopped is not made again by the same move", async () => {
  await host.start();
  await host.userWrites("Ship it");
  await host.turnEnds([edit("a.ts")]);
  const goal = { objective: "Ship it", state: "on", reason: null } as const;
  const take = (move: string) => takeGoal(host.paseo, host.agent.id, goal, move);
  await take("first");
  await host.userWrites("Go on");
  await host.turnEnds();
  await host.reviewerEnds({ verdict: "done", reason: "42 passed" });
  // Told once it is on the disk, which the restart reads.
  await until(() => expect(host.notified).toHaveLength(1));
  await host.start();
  expect(await take("first")).toBe(false);
  expect(host.goal()).toBeUndefined();

  expect(await take("second")).toBe(true);
  await host.call("goal.stop", {});
  expect(await take("second")).toBe(false);
  expect(host.goal()).toBeUndefined();
});
