import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { ImportHost, ScheduleState } from "../import/host.js";
import { SWITCH_ROW } from "../../shared/accounts/contracts.js";
import { isWrittenByPlugin } from "../message-origin.js";
import { listChats } from "../rooms/chats.js";
import type { Back } from "./a1pa-app.js";
import type { Captured, Progress, Said } from "./journal.js";
import { cutHereWords, isResume } from "./words.js";

type Paseo = PluginHandlerContext["paseo"];
type Agent = ReturnType<Paseo["agents"]["ref"]>;

/** Rows read back to find what a turn answers. */
const ASKED_WITHIN = 200;
/** Looks at the chats until none does anything: each one can start another as it stops. */
const PASSES = 20;

interface WayBack {
  paseo: Paseo;
  host: ImportHost;
  /** a1pa's chat of each agent that came from it: `end` is the last row its history had there. */
  imported: ReadonlyMap<string, { id: string; end: number }>;
  /** Agents whose turn was still to be taken up here. */
  waiting: ReadonlySet<string>;
  /** Of the schedules at work here, the key of each. */
  timers: ReadonlyMap<string, string>;
  /** What a stop left of an earlier try. */
  captured: Captured | null;
  /** On the disk once it resolves; from then on nothing new begins in `agents`. */
  keep(captured: Captured): Promise<void>;
}

export const NOTHING_CAPTURED: Captured = { agents: [], chats: {}, timers: {} };

/**
 * Stops all that came from a1pa, and all it started here, and finds what it was in the middle of.
 * Each thing is on the disk before it is taken away, and looked for again after: what comes
 * meanwhile is refused, or found.
 */
export async function stopWork(way: WayBack): Promise<Captured> {
  const captured = structuredClone(way.captured ?? NOTHING_CAPTURED);
  const schedules = await way.host.listSchedules();
  captured.agents = [...(await findFamily(way, schedules)).keys()];
  await way.keep(captured);
  await stopTimers(way, captured, schedules);
  for (let pass = 0; pass < PASSES; pass += 1) {
    const family = await findFamily(way, await way.host.listSchedules());
    captured.agents = [...family.keys()];
    const agents = captured.agents.map((id) => way.paseo.agents.ref(id));
    const queues = new Map<string, Said[]>();
    for (const agent of agents) {
      const { items } = await agent.queue.list();
      queues.set(agent.id, items);
      const chat = way.imported.get(agent.id);
      if (!chat) continue;
      // What Paseo itself says of the chats stopped below is not a1pa's to hear.
      const own = pass === 0 ? items : items.filter(({ sender }) => !isNotice(sender));
      await captureChat(captured, chat, agent, { items: own, waiting: way.waiting });
    }
    await way.keep(captured);
    let isQuiet = true;
    for (const agent of agents) {
      const items = queues.get(agent.id) ?? [];
      for (const { id } of items) await agent.queue.withdraw(id);
      const isWorking = family.get(agent.id) === true;
      if (isWorking) await way.host.stopTurn(agent.id);
      if (isWorking || way.host.isBusy(agent.id)) await way.host.closeAgent(agent.id);
      if (isWorking || items.length > 0) isQuiet = false;
    }
    if (isQuiet) return captured;
  }
  throw new Error("The chats that came from a1pa do not come to rest");
}

function isNotice(sender: { kind: string }): boolean {
  return sender.kind === "agent_notification" || sender.kind === "change_request_update";
}

/** The agents from a1pa, those they started, those a1pa's tasks made: and whether each works. */
async function findFamily(
  { paseo, imported, timers }: WayBack,
  schedules: readonly ScheduleState[],
): Promise<Map<string, boolean>> {
  const chats = await listChats(paseo);
  const roots = new Set([
    ...imported.keys(),
    ...schedules.filter(({ id }) => timers.has(id)).flatMap(({ agents }) => agents),
  ]);
  const isInside = (id: string | null, seen = 0): boolean =>
    id !== null &&
    (roots.has(id) || (seen < chats.size && isInside(chats.get(id)?.parentId ?? null, seen + 1)));
  return new Map(
    [...chats.values()].filter(({ id }) => isInside(id)).map((one) => [one.id, one.isWorking]),
  );
}

async function stopTimers(
  { host, timers, keep }: WayBack,
  captured: Captured,
  schedules: readonly ScheduleState[],
): Promise<void> {
  const known = new Set(schedules.map(({ id }) => id));
  // One that is gone was deleted here: a1pa does not run it again either.
  for (const [id, key] of timers)
    if (!known.has(id)) captured.timers[key] ??= { next: null, left: null, paused: false };
  const agents = new Set(captured.agents);
  for (const schedule of schedules) {
    const key = timers.get(schedule.id);
    if (key === undefined && !(schedule.agentId && agents.has(schedule.agentId))) continue;
    // Kept before the pause, which forgets the next run.
    if (key !== undefined && !captured.timers[key]) {
      captured.timers[key] = progressOf(schedule);
      await keep(captured);
    }
    if (schedule.status !== "active") continue;
    await host.pauseSchedule(schedule.id);
    const after = (await host.listSchedules()).find(({ id }) => id === schedule.id);
    // It ran in between: that run is stopped with the others, and is a1pa's to do.
    if (key !== undefined && after && after.begun > schedule.begun && after.running !== null)
      captured.timers[key] = { next: after.running, left: after.left, paused: false };
  }
  await keep(captured);
}

/** A run that is cut is still to do. */
function progressOf({ status, next, left, running }: ScheduleState): Progress {
  if (running !== null) return { next: running, left, paused: false };
  if (status === "completed") return { next: null, left: null, paused: false };
  return { next, left, paused: status === "paused" };
}

async function captureChat(
  { chats }: Captured,
  { id: chatId, end }: { id: string; end: number },
  agent: Agent,
  { items, waiting }: { items: readonly Said[]; waiting: ReadonlySet<string> },
): Promise<void> {
  const known = chats[chatId];
  const { entries } = await agent.timeline.refetch({ direction: "tail", limit: ASKED_WITHIN });
  // Stopped since, it is at rest, and what it was asked at the last moment is still to be done.
  const isUnfinished =
    agent.status === "running" || agent.status === "error" || (known?.asked.length ?? 0) > 0;
  const since = entries.filter(({ seqEnd }) => seqEnd > end);
  const asked = isUnfinished ? askedIn(since.map(({ item }) => item)) : [];
  if (!known && asked.length === 0 && items.length === 0 && !waiting.has(agent.id)) return;
  const chat = known ?? { asked: [], queued: [], isTheirs: false };
  chats[chatId] = chat;
  const seen = new Set([...chat.asked, ...chat.queued].map(({ id }) => id));
  const add = (to: Said[], said: readonly Said[]) => {
    for (const { id, text } of said) {
      if (seen.has(id)) continue;
      seen.add(id);
      to.push({ id, text });
    }
  };
  add(chat.asked, asked);
  add(chat.queued, items);
  chat.isTheirs ||= waiting.has(agent.id) || chat.asked.some(({ text }) => isResume(text));
}

type Item = Awaited<ReturnType<Agent["timeline"]["refetch"]>>["entries"][number]["item"];

/** What Paseo writes at the end of a turn that failed, and this plugin as it waits to resume one. */
function saysItFailed(item: Item): boolean {
  if (item.type === "plugin") return item.kind === SWITCH_ROW.kind;
  return item.type === "assistant_message" && item.text.startsWith("[System Error]");
}

/**
 * What was to be answered, in order: the messages of the last turn, and of those before it that
 * failed.
 */
function askedIn(items: readonly Item[]): Said[] {
  const asked: Said[] = [];
  let hasFailed = false;
  const add = (id: string, text: string) => {
    asked.unshift({ id, text });
    // The turn before is another one.
    hasFailed = false;
  };
  for (const item of items.toReversed()) {
    hasFailed ||= saysItFailed(item);
    // A resume after a limit or a failure asks nothing of its own.
    if (isWrittenByPlugin(item, "accounts")) continue;
    if (item.type === "user_message") add(item.clientMessageId ?? item.text, item.text);
    // Paseo shows what other agents, wake-ups and schedules ask as a call of a tool.
    else if (item.type === "tool_call" && item.callId.startsWith("paseo-")) {
      if (item.detail.type === "plain_text" && item.detail.text)
        add(item.callId.replace(/^paseo-[a-z-]+:/u, ""), item.detail.text);
    } else if (
      asked.length > 0 &&
      !hasFailed &&
      (item.type === "assistant_message" || item.type === "tool_call")
    )
      break;
  }
  return asked;
}

/** What a1pa is told. `moved`: its ids of the chats that did something here, or were to. */
export function backOf(
  id: string,
  { chats, timers }: Captured,
  { moved, given }: { moved: readonly string[]; given: ReadonlySet<string> },
): Back {
  const back: Back = { id, wentOn: [], toSend: {}, wakes: {}, tasks: {} };
  for (const chatId of new Set([...moved, ...Object.keys(chats)])) {
    const { asked, queued, isTheirs } = chats[chatId] ?? { asked: [], queued: [], isTheirs: false };
    const texts = (said: readonly Said[]) => said.map(({ text }) => text);
    let left: string[];
    if (isTheirs) {
      // a1pa has kept its turn, and what it had behind it.
      left = texts(
        [...asked, ...queued].filter((one) => !given.has(one.id) && !isResume(one.text)),
      );
    } else {
      back.wentOn.push(chatId);
      left = [...(asked.length > 0 ? [cutHereWords(texts(asked))] : []), ...texts(queued)];
    }
    if (left.length > 0) back.toSend[chatId] = left;
  }
  for (const [key, progress] of Object.entries(timers)) {
    const [, kind, of, name] = /^(wake|task):([^:]*)(?::([\s\S]*))?$/u.exec(key) ?? [];
    if (kind === "wake" && of && name !== undefined) (back.wakes[of] ??= {})[name] = progress;
    else if (kind === "task" && of) back.tasks[of] = progress;
  }
  return back;
}
