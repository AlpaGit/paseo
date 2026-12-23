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
import { SwitchJournal, type QuestionSet, type SwitchFile } from "./journal.js";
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
  /** a1pa's command line asks for the work. */
  ask = () => {};
  /** What Paseo says of the agents that are not at rest: the message their turn answers. */
  readonly unfinished = new Map<string, object[]>();
  /** What Paseo's queue took, each message once: a known id changes nothing. */
  readonly sent = new Map<string, string>();
  readonly resumed = new Map<string, string>();
  readonly questions = new Map<string, QuestionSet>();
  readonly queues = new Map<string, { id: string; text: string; sender: { kind: string } }[]>();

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
    takeQuestions: (_work, id, set) => alive(() => void world.questions.set(id, set)),
    giveBackQuestions: () => alive(() => undefined),
    takeGoal: () => alive(() => false),
    followGoal: () => alive(() => undefined),
    pauseGoals: () => alive(() => undefined),
    carrySettings: () => alive(() => undefined),
  };
  const paseo = {
    agents: {
      list: async () => ({
        entries: [...world.host.records.values()].map(({ id, labels, metadata }) => ({
          agent: {
            id,
            labels,
            metadata,
            status: world.unfinished.has(id) && world.host.open.has(id) ? "running" : "idle",
          },
        })),
        pageInfo: { hasMore: false },
      }),
      ref: (agentId: string) => ({
        id: agentId,
        status: world.unfinished.has(agentId) ? "running" : "idle",
        timeline: {
          refetch: async () => ({
            // After the history it came with.
            entries: (world.unfinished.get(agentId) ?? []).map((item, i) => ({
              item,
              seqEnd: 100 + i,
            })),
          }),
        },
        queue: {
          list: async () => ({ items: [...(world.queues.get(agentId) ?? [])] }),
          withdraw: async (id: string) => {
            const items = world.queues.get(agentId) ?? [];
            world.queues.set(
              agentId,
              items.filter((item) => item.id !== id),
            );
          },
        },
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
    writeAskBack: async () => [],
    followAskBack: async (onAsked) => {
      world.ask = onAsked;
      return () => undefined;
    },
    checked: () => undefined,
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
  expect(world.texts(QUEUED)).toEqual(["First", "Second"]);
  expect(world.texts(PARENT)).toEqual([`[Tests] Report of chat ${CHILD}: green`]);
  expect([...world.resumed.keys()]).toEqual([`one-${agentIdOf(CHILD)}`]);
  expect(world.host.followed).toContain(`${agentIdOf(PARENT)} ${agentIdOf(CHILD)}`);
  expect([...world.host.schedules.values()]).toEqual(["active", "active"]);
  // The one missed is due at once: it runs as soon as its chat is at rest.
  expect([...world.host.nextRuns.values()]).toEqual([AT - 1, AT + 60_000]);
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

test("the answers given to a call of ask wait here for the last one, as they did in a1pa", async () => {
  const world = new World();
  const asked = (words: string, more: object) => ({
    set: 1,
    question: { text: words, choices: [{ label: "Blue" }, { label: "Gray" }] },
    answered: false,
    ...more,
  });
  const chat = world.a1pa.chats[2];
  if (!chat) throw new Error("no chat");
  chat.more = {
    ...chat.more,
    questions: [
      { ...asked("Of a list?", {}), set: 3, elsewhere: true },
      asked("Color?", { answered: true, answer: { picked: [1] } }),
      asked("Size?", {}),
      // Both answered, the agent not told yet: it is, with the other messages.
      { ...asked("Name?", { answered: true, answer: { own: "Ada" } }), set: 2 },
    ],
  };
  const { switcher, paseo } = await live(world);
  await switcher.start(paseo, []);
  const { counts, leftovers } = await reached(switcher, "done");
  expect(leftovers).toContainEqual({ kind: "list_question", what: "Of a list?" });
  await switcher.settled();
  expect(counts).toContainEqual({ what: "questions", there: 2, here: 2 });
  const [set] = world.questions.values();
  expect(set?.questions.map(({ answer }) => answer)).toEqual([
    { kind: "picked", choices: [1] },
    null,
  ]);
  const [told, ...rest] = world.texts(QUEUED);
  expect(told).toContain("Ada");
  expect(rest).toEqual(["First", "Second"]);
});

const said = (id: string, words: string) => ({
  type: "user_message",
  clientMessageId: id,
  text: words,
});

async function moved(world: World) {
  const { switcher, paseo } = await live(world);
  await switcher.start(paseo, []);
  await reached(switcher, "done");
  await switcher.settled();
  return { switcher, paseo };
}

/** The child had only taken up its cut turn; the parent met a limit on two messages. */
function atWork(world: World): void {
  const user = { sender: { kind: "user" } };
  world.unfinished.set(agentIdOf(CHILD), [said("r", [...world.resumed.values()][0] ?? "")]);
  world.queues.set(agentIdOf(CHILD), [
    { id: `a1pa-one-${CHILD}-0`, text: "Then this", ...user },
    { id: "mine", text: "And that", ...user },
  ]);
  world.unfinished.set(agentIdOf(PARENT), [
    said("1", "Answered before"),
    { type: "assistant_message", text: "Yes" },
    said("2", "The child is done"),
    // It failed: neither was answered.
    { type: "assistant_message", text: "Limit" },
    { type: "assistant_message", text: "[System Error] Limit" },
    said("3", "And tell me"),
  ]);
  world.host.open.add(agentIdOf(CHILD)).add(agentIdOf(PARENT));
}

function expectAllGivenBack({ back, host }: World): void {
  expect(new Set(back?.wentOn)).toEqual(new Set([PARENT, QUEUED]));
  expect(back?.toSend[CHILD]).toEqual(["And that"]);
  expect(back?.toSend[PARENT]?.[0]).toContain("this:\n\nThe child is done\n\nAnd tell me\n");
  expect([...host.schedules.values()]).toEqual(["paused", "paused"]);
}

test("going back stops what came here, and tells a1pa what it must not do again", async () => {
  const world = new World();
  const { switcher, paseo } = await moved(world);
  atWork(world);
  const [missed, later] = [...world.host.schedules.keys()];
  // The first ran once, the second is running: that run is cut, so it is still to do.
  world.host.progress.set(missed ?? "", { next: AT + 600_000, left: 2, begun: 1 });
  world.host.progress.set(later ?? "", { next: null, left: 1, begun: 1, running: AT + 60_000 });
  // A message sent as the parent's turn stops.
  world.host.onStop = (agentId) => {
    if (agentId !== agentIdOf(PARENT)) return;
    world.unfinished.delete(agentId);
    const late = { id: "late", text: "One more thing", sender: { kind: "user" } };
    world.queues.set(agentId, [late]);
  };
  await switcher.goBack(paseo);
  await reached(switcher, "idle");
  expect(world.isGone).toBe(false);
  expectAllGivenBack(world);
  expect(world.back?.toSend[PARENT]).toHaveLength(2);
  expect(world.back?.toSend[PARENT]?.[1]).toBe("One more thing");
  expect(world.back?.wakes).toEqual({
    [QUEUED]: { missed: { next: AT + 600_000, left: 2, paused: false } },
    dddddddddddddddd: { later: { next: AT + 60_000, left: 1, paused: false } },
  });
});

test("asked for from a1pa's own command line, the work goes back the same way", async () => {
  const world = new World();
  const { switcher } = await moved(world);
  atWork(world);
  world.ask();
  await reached(switcher, "idle");
  expect(world.isGone).toBe(false);
  expectAllGivenBack(world);
});

test("a1pa has its work again as the daemon starts: what came from it stops here", async () => {
  const world = new World();
  const before = await moved(world);
  await before.switcher.stop();
  atWork(world);
  world.isGone = false;
  const { switcher, paseo } = await live(world);
  await switcher.daemonStarted(paseo);
  expect(switcher.state().stage).toBe("idle");
  expect(new Set(world.host.stopped)).toEqual(new Set([agentIdOf(PARENT), agentIdOf(CHILD)]));
  expect([...world.host.schedules.values()]).toEqual(["paused", "paused"]);
  expect(world.back).toBeNull();
});

test.each([1, 2, 3, 4])("cut at its step %i, the way back still tells all of it", async (step) => {
  const world = new World();
  const before = await moved(world);
  await before.switcher.stop();
  atWork(world);
  let steps = 0;
  const first = await live(world, ({ stage, back }) => {
    steps += stage === "returning" && back ? 1 : 0;
    return steps === step;
  });
  await first.switcher.goBack(first.paseo).catch(() => undefined);
  await first.switcher.settled();
  // As the kill leaves Paseo: no turn is at work any more.
  world.host.open.clear();

  const { switcher, paseo } = await live(world);
  await switcher.daemonStarted(paseo);
  await reached(switcher, "idle");
  expectAllGivenBack(world);
});
