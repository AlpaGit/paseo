import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { Stage, SwitchState, Working } from "../../shared/switch/contracts.js";
import { AT, FakeA1pa, FakeHost, newImporter, wake } from "../import/fakes.js";
import { agentIdOf } from "../import/plan.js";
import { NoRoomError } from "../import/room.js";
import { NOTHING_DONE, type A1paApp, type Back } from "./a1pa-app.js";
import { SwitchJournal, type SwitchFile, type Work } from "./journal.js";
import { Switcher, type SwitchParts } from "./switcher.js";

const PARENT = "aaaaaaaaaaaaaaaa";
const CHILD = "bbbbbbbbbbbbbbbb";
const QUEUED = "cccccccccccccccc";
const NOTHING_WORKS: Working = { turns: [], left_running: [], windows: false };

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "alpa-switch-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** Both apps, which outlive the daemon: what each did, to see that nothing is done twice. */
class World {
  readonly a1pa = new FakeA1pa(home);
  readonly host = new FakeHost(home);
  isGone = false;
  working = NOTHING_WORKS;
  back: Back | null = null;
  isFull = () => false;
  /** What Paseo says of the agents that are not at rest: the message their turn answers. */
  readonly unfinished = new Map<string, string>();
  /** What Paseo's queue took, each message once: a known id changes nothing. */
  readonly sent = new Map<string, string>();
  readonly resumed = new Map<string, string>();
  readonly questions = new Map<string, number>();
  readonly queues = new Map<string, { id: string; text: string }[]>();

  constructor() {
    const said: FakeA1pa["chats"][number]["said"] = [["user", "Do it"]];
    this.a1pa.chats = [
      { id: PARENT, said, more: { reports: [`[Tests] Report of chat ${CHILD}: green`] } },
      { id: CHILD, said, more: { launched_by: PARENT, cut: true, queue: [text("Then this")] } },
      {
        id: QUEUED,
        said,
        more: {
          queue: [text("First"), text("Second")],
          draft: "Half a sen",
          wakes: [{ ...wake("missed"), next: AT - 1 }],
        },
      },
      { id: "dddddddddddddddd", said, more: { wakes: [{ ...wake("later"), next: AT + 60_000 }] } },
    ];
  }

  texts(chatId: string): string[] {
    return [...this.sent].flatMap(([key, words]) =>
      key.startsWith(`${agentIdOf(chatId)} `) ? [words] : [],
    );
  }
}

function text(words: string) {
  return { text: words, files: [] };
}

class Killed extends Error {}

/** One life of the daemon. Killed once `dies` says so, it does nothing more. */
async function live(world: World, dies: (file: SwitchFile) => boolean = () => false) {
  let isDead = false;
  const alive = <T>(answer: () => T): Promise<T> =>
    isDead ? Promise.reject(new Killed()) : Promise.resolve(answer());
  const real = await SwitchJournal.open(home);
  const journal = {
    get data() {
      return real.data;
    },
    async set(change: Partial<SwitchFile>) {
      if (isDead) throw new Killed();
      await real.set(change);
      if (!dies(real.data)) return;
      isDead = true;
      throw new Killed();
    },
  } as SwitchJournal;
  const a1pa: A1paApp = {
    look: () => alive(() => (world.isGone ? null : world.working)),
    handOver: ({ signal }) =>
      new Promise((resolve, reject) => {
        const leave = () => {
          world.isGone = true;
          resolve({ moved: true });
        };
        if (isDead) reject(new Killed());
        else if (world.isGone || world.working.turns.length === 0) leave();
        else
          signal.addEventListener("abort", () =>
            resolve({ moved: false, problem: { kind: "failed", detail: "" } }),
          );
      }),
    takeBack: (back) =>
      alive(() => {
        world.isGone = false;
        world.back = back;
      }),
  };
  const parts: SwitchParts = {
    accounts: {
      adoptAccounts: () => alive(() => ({ accounts: {}, missing: [], notes: [], left: [] })),
      openAdopted: () => alive(() => undefined),
      resumeTurns: (turns: readonly { key: string; text: string }[]) =>
        alive(() => {
          for (const { key, text: words } of turns) world.resumed.set(key, words);
        }),
      turnsWaiting: () => alive(() => []),
      giveBackAccounts: () => alive(() => undefined),
    } as unknown as SwitchParts["accounts"],
    takeQuestions: (work: Work, id) =>
      alive(() => void world.questions.set(id, work.questions.length)),
    takeGoal: () => alive(() => false),
    followGoal: () => alive(() => undefined),
    pauseGoals: () => alive(() => undefined),
    carrySettings: () => alive(() => undefined),
  };
  const paseo = {
    agents: {
      list: async () => ({ entries: [], pageInfo: { hasMore: false } }),
      ref: (agentId: string) => ({
        status: world.unfinished.has(agentId) ? "running" : "idle",
        timeline: {
          refetch: async () => ({
            entries: [{ item: { type: "user_message", text: world.unfinished.get(agentId) } }],
          }),
        },
        queue: { list: async () => ({ items: world.queues.get(agentId) ?? [] }) },
        send: (words: string, { messageId }: { messageId: string }) =>
          alive(() => {
            expect(world.isGone).toBe(true);
            const key = `${agentId} ${messageId}`;
            if (!world.sent.has(key)) world.sent.set(key, words);
          }),
      }),
    },
  } as unknown as PluginHandlerContext["paseo"];
  const switcher = new Switcher({
    journal,
    importer: newImporter(world.a1pa, world.host, home),
    host: () => world.host,
    a1pa,
    parts: () => parts,
    catalog: async () => [],
    projectKeyOf: () => async () => null,
    requireRoom: async () => {
      if (world.isFull()) throw new NoRoomError("C:/", 5, 1);
    },
    home,
    now: () => AT,
    newId: () => "one",
    wait: async () => undefined,
  });
  return { switcher, paseo };
}

async function reached(switcher: Switcher, stage: Stage): Promise<SwitchState> {
  const { promise, resolve } = Promise.withResolvers<SwitchState>();
  const stop = switcher.follow((state) => {
    if (state.stage === stage) resolve(state);
  });
  const state = await promise;
  stop();
  return state;
}

function expectAllGoesOn(world: World): void {
  expect(world.texts(QUEUED)).toEqual(["First", "Second", "[Wake missed]\n\nLook."]);
  expect(world.texts(PARENT)).toEqual([`[Tests] Report of chat ${CHILD}: green`]);
  expect([...world.resumed.keys()]).toEqual([`one-${agentIdOf(CHILD)}`]);
  expect(world.host.followed).toContain(`${agentIdOf(PARENT)} ${agentIdOf(CHILD)}`);
  expect([...world.host.schedules.values()]).toEqual(["active", "active"]);
  // The one missed went with its chat's other messages, so its schedule waits for the next.
  expect([...world.host.nextRuns.values()]).toEqual([undefined, AT + 60_000]);
}

test("one gesture moves the work: each message once, in order, and only once a1pa is gone", async () => {
  const world = new World();
  const { switcher, paseo } = await live(world);
  await switcher.start(paseo, []);
  const state = await reached(switcher, "done");
  await switcher.settled();

  expect(state).toMatchObject({ problem: null, goesOn: 3, seen: false });
  expect(state.counts.filter(({ there, here }) => there !== here)).toEqual([]);
  expectAllGoesOn(world);
  // What a turn was cut with comes first: its queue follows it.
  expect(world.texts(CHILD)).toEqual([]);
  await switcher.turnTaken(agentIdOf(CHILD));
  await switcher.turnTaken(agentIdOf(CHILD));
  expect(world.texts(CHILD)).toEqual(["Then this"]);
});

test.each<[string, (file: SwitchFile) => boolean]>([
  ["preparing", ({ stage }) => stage === "preparing"],
  ["a1pa ends its work", ({ stage }) => stage === "leaving"],
  ["counting", ({ stage }) => stage === "checking"],
  ["starting", ({ stage }) => stage === "starting"],
  ["sending", ({ sent }) => sent.length === 1],
])("a daemon killed while %s goes on from there, and does nothing twice", async (_when, dies) => {
  const world = new World();
  const first = await live(world, dies);
  await first.switcher.start(first.paseo, []).catch(() => undefined);
  await first.switcher.settled();

  const { switcher, paseo } = await live(world);
  await switcher.daemonStarted(paseo);
  await reached(switcher, "done");
  await switcher.settled();
  expectAllGoesOn(world);
});

test("something missing here stops the move, and a1pa comes back as it was", async () => {
  const world = new World();
  world.host.scheduleStatus = async () => null;
  const { switcher, paseo } = await live(world);
  await switcher.start(paseo, []);
  const { problem } = await reached(switcher, "idle");
  expect(problem).toEqual({ kind: "gap", detail: "wakes 0/2" });
  expect(world.isGone).toBe(false);
  expect(world.back).toEqual(NOTHING_DONE);
  expect(world.sent.size).toBe(0);
  expect([...world.host.schedules.values()]).toEqual(["paused", "paused"]);
});

test.each([
  ["before anything comes, a1pa is not even asked", (world: World) => !world.isGone],
  ["once a1pa is gone, it comes back", (world: World) => world.isGone],
])("a disk with too little room stops the move: %s", async (_when, isFull) => {
  const world = new World();
  world.isFull = () => isFull(world);
  const { switcher, paseo } = await live(world);
  await switcher.start(paseo, []);
  const { problem } = await reached(switcher, "idle");
  expect(problem).toMatchObject({ kind: "no_room", room: { disk: "C:/", needed: 5, free: 1 } });
  expect(world.isGone).toBe(false);
  expect(world.sent.size).toBe(0);
});

test("what an agent left running is asked about, and cancelling leaves a1pa at work", async () => {
  const world = new World();
  world.working = {
    turns: [{ id: PARENT, title: "Tests" }],
    left_running: [{ id: PARENT, title: "Tests", what: "npm run dev", since: AT }],
    windows: false,
  };
  const { switcher, paseo } = await live(world);
  await switcher.start(paseo, []);
  await reached(switcher, "asking");
  await switcher.choose(paseo, false);
  expect(switcher.state().stage).toBe("leaving");
  await switcher.cancel();
  expect(switcher.state()).toMatchObject({ stage: "idle", problem: null });
  expect(world).toMatchObject({ isGone: false, back: null });
  expect(world.sent.size).toBe(0);
});

test("going back stops what came here, and tells a1pa what it must not do again", async () => {
  const world = new World();
  const { switcher, paseo } = await live(world);
  await switcher.start(paseo, []);
  await reached(switcher, "done");
  await switcher.settled();
  // The child had only taken up its cut turn, with a new message of the user's behind it; the
  // parent answers a report; the third did everything.
  world.unfinished.set(agentIdOf(CHILD), [...world.resumed.values()][0] ?? "");
  world.queues.set(agentIdOf(CHILD), [
    { id: `a1pa-one-${CHILD}-0`, text: "Then this" },
    { id: "mine", text: "And that" },
  ]);
  world.unfinished.set(agentIdOf(PARENT), "The child is done");
  await switcher.goBack(paseo);
  await reached(switcher, "idle");
  expect(world.isGone).toBe(false);
  expect(new Set(world.back?.wentOn)).toEqual(new Set([PARENT, QUEUED]));
  expect(world.back?.toSend).toEqual({
    [PARENT]: [expect.stringContaining("The child is done")],
    [CHILD]: ["And that"],
  });
  expect([...world.host.schedules.values()]).toEqual(["paused", "paused"]);
});
