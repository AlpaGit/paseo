import type { Count, Leftover } from "../../shared/switch/contracts.js";
import { DRAFT_KEY } from "../../shared/switch/contracts.js";
import type { Question } from "../../shared/decisions/contracts.js";
import type { Conversation, Header } from "../import/format.js";
import type { AgentRecord, ImportHost } from "../import/host.js";
import type { Ledger } from "../import/ledger.js";
import { agentIdOf, workspaceIdOf, type Plan, type PlannedChat } from "../import/plan.js";
import type { PlannedTimer } from "../import/timers.js";
import type { Message, TimerToStart, Work } from "./journal.js";
import { resumeWords, withFiles } from "./words.js";

/** The conversation a report comes from: `[Title] … chat <id> …`. */
const SENDER = /\bchat ([0-9a-f]{16})\b/iu;

function openQuestions({ questions }: Conversation): Question[] {
  return questions
    .filter(({ answered }) => !answered)
    .map(({ question: { text, context, choices, multi, blocks } }) => ({
      text,
      context,
      choices,
      multiple: multi,
      blocks,
    }));
}

function goalOf({ goal }: Conversation): Work["goal"] {
  if (!goal || goal.state === "done") return null;
  const state = goal.state === "paused" || goal.state === "blocked" ? goal.state : "on";
  return { objective: goal.text, state, reason: goal.why ?? null };
}

function due(chat: Conversation, now: number) {
  return chat.wakes.filter(({ paused, next }) => !paused && next !== undefined && next <= now);
}

/**
 * What each conversation was in the middle of, in the order a1pa would have taken it up: its turn,
 * the reports it had not been given, what the user sent, then a wake-up missed meanwhile.
 */
export function planWork(header: Header, plan: Plan, switchId: string, now: number): Work[] {
  const known = new Set(plan.chats.map(({ chat }) => chat.id));
  const work: Work[] = [];
  for (const { chat, root, archived } of plan.chats) {
    const resumed = resumeWords(chat);
    const messages: Message[] = [];
    const questions = openQuestions(chat);
    const asks = questions.length > 0;
    const add = (text: string, from: string | null, own = false) =>
      messages.push({
        // The user's own words keep an id of their own kind (`isWrittenByUser`), but where questions
        // are open: read as written now, they would take those away.
        id: `${own && !asks ? "a1pa" : "alpa-switch"}-${switchId}-${chat.id}-${messages.length}`,
        text,
        from,
      });
    for (const report of chat.reports) {
      const sender = SENDER.exec(report.slice(0, 400))?.[1];
      add(report, sender && known.has(sender) ? agentIdOf(sender) : null);
    }
    for (const waiting of [...chat.unsent, ...chat.queue]) {
      add(withFiles(waiting, header.files), null, true);
    }
    const isMoving = resumed !== null || messages.length > 0;
    // One at rest is woken by its own schedule; Paseo would drop a run that finds it at work.
    if (isMoving)
      for (const { name, text } of due(chat, now)) add(`[Wake ${name}]\n\n${text}`, null);

    const goal = goalOf(chat);
    if (!isMoving && questions.length === 0 && !goal) continue;
    // a1pa takes up nothing in a conversation it put away.
    if (archived && !isMoving) continue;
    work.push({
      agentId: agentIdOf(chat.id),
      parentAgentId:
        chat.launched_by && known.has(chat.launched_by) ? agentIdOf(chat.launched_by) : null,
      workspaceId: workspaceIdOf(root.id),
      resume: resumed === null ? null : { why: chat.cut ? "cut" : "limit", text: resumed },
      messages,
      questions,
      goal,
    });
  }
  return work;
}

/** Whether a chat may go on as soon as a1pa has let go, as far as is known while it works. */
export function mayGoOn(chat: Conversation, atWork: ReadonlySet<string>): boolean {
  const { cut, waiting, unsent, queue, reports, wakes } = chat;
  const pending = [waiting, unsent, queue, reports, wakes.filter(({ paused }) => !paused)];
  return (
    cut === true ||
    atWork.has(chat.id) ||
    pending.some(({ length }) => length > 0) ||
    goalOf(chat)?.state === "on"
  );
}

/** When each wake-up and task runs next: a run missed meanwhile comes once, at once. */
export function planTimerStarts(
  timers: readonly PlannedTimer[],
  ledger: Pick<Ledger, "schedule">,
  work: readonly Work[],
  now: number,
): TimerToStart[] {
  const moving = new Set(
    work.filter(({ resume, messages }) => resume || messages.length > 0).map((one) => one.agentId),
  );
  return timers.flatMap((timer) => {
    const scheduleId = ledger.schedule(timer.key);
    if (!scheduleId || !timer.runsInA1pa) return [];
    const { next } = timer;
    const isGiven = timer.chatId !== null && moving.has(agentIdOf(timer.chatId));
    // Handed to the agent with its other messages: `planWork`.
    return [{ scheduleId, next: next !== null && next <= now && isGiven ? null : next }];
  });
}

interface Here {
  host: Pick<ImportHost, "record" | "head" | "scheduleStatus">;
  ledger: Ledger;
  timers: readonly PlannedTimer[];
  work: readonly Work[];
  rooms: readonly { state: string }[];
}

function sum(numbers: readonly number[]): number {
  return numbers.reduce((total, number) => total + number, 0);
}

function countOf(what: Count["what"], there: number, here: number): Count {
  return { what, there, here };
}

/** Every thing a1pa holds beside what is here of it, read anew on both sides. */
export async function countAll(
  plan: Plan,
  { host, ledger, timers, work, rooms }: Here,
): Promise<Count[]> {
  const { chats } = plan;
  const records = new Map<string, AgentRecord>();
  let messages = 0;
  for (const { chat } of chats) {
    const agentId = agentIdOf(chat.id);
    const record = await host.record(agentId);
    const known = ledger.chat(chat.id);
    if (!record || !known?.whole || known.removed) continue;
    records.set(chat.id, record);
    // Its history ends where the import left it, or further: someone went on here.
    if (((await host.head(agentId)) ?? 0) >= known.seq) messages += known.pages;
  }
  const alive = await Promise.all(
    timers.map(async ({ key, kind }) => {
      const id = ledger.schedule(key);
      return { kind, isHere: id !== undefined && (await host.scheduleStatus(id)) !== null };
    }),
  );
  const timersOf = (kind: PlannedTimer["kind"]) => {
    const own = alive.filter((timer) => timer.kind === kind);
    return [own.length, own.filter(({ isHere }) => isHere).length] as const;
  };
  const of = <T>(read: (chat: Conversation) => T[]) =>
    sum(chats.map(({ chat }) => read(chat).length));
  const drafts = chats.filter(({ chat }) => chat.draft);
  const workOf = new Map(work.map((one) => [one.agentId, one]));
  const isTaken = ({ chat }: PlannedChat) => workOf.has(agentIdOf(chat.id));
  const goals = chats.filter(({ chat, archived }) => !archived && goalOf(chat));
  const asked = chats.filter(({ archived }) => !archived);
  return [
    countOf("chats", chats.length, records.size),
    countOf("messages", sum(chats.map(({ chat }) => chat.pages ?? 0)), messages),
    countOf("tasks", ...timersOf("task")),
    countOf("wakes", ...timersOf("wake")),
    countOf(
      "queued",
      of(({ queue, unsent, reports }) => [...queue, ...unsent, ...reports]),
      sum(work.map((one) => one.messages.filter(({ text }) => !text.startsWith("[Wake ")).length)),
    ),
    countOf(
      "drafts",
      drafts.length,
      drafts.filter(({ chat }) => records.get(chat.id)?.metadata[DRAFT_KEY] !== undefined).length,
    ),
    countOf(
      "questions",
      sum(asked.map(({ chat }) => openQuestions(chat).length)),
      sum(work.map(({ questions }) => questions.length)),
    ),
    countOf("goals", goals.length, goals.filter(isTaken).length),
    countOf(
      "rooms",
      plan.rooms.length,
      rooms.filter(({ state }) => state === "here" || state === "continued").length,
    ),
  ];
}

export function isWhole(counts: readonly Count[]): boolean {
  return counts.every(({ there, here }) => here >= there);
}

/** a1pa's settings with no equal here that a plugin can set. */
function listSettings({ settings }: Header): Leftover[] {
  const { default_pick: pick, dictation_language: language, theme, text_scale: scale } = settings;
  const hasColors = theme === "custom" || typeof settings.signature === "string";
  const { model } = (pick ?? {}) as { model?: string };
  return [
    ...(model ? [{ kind: "default_model" as const, what: model }] : []),
    ...(typeof language === "string" && language !== "auto"
      ? [{ kind: "dictation_language" as const, what: language }]
      : []),
    ...(hasColors ? [{ kind: "colors" as const, what: "" }] : []),
    ...(typeof scale === "number" && scale !== 100
      ? [{ kind: "text_size" as const, what: `${scale} %` }]
      : []),
  ];
}

/** What has no place here, or waits for the user. */
export function listLeftovers(
  header: Header,
  plan: Plan,
  files: readonly { name: string; missing: readonly { kind: string; detail: string }[] }[],
): Leftover[] {
  const api = new Set(
    header.connectors.filter(({ kind }) => !kind.endsWith("-account")).map(({ id }) => id),
  );
  const servers = header.settings.mcp_servers;
  return [
    ...plan.chats
      .filter(({ chat, archived }) => !archived && api.has(chat.pick?.connector ?? ""))
      .map(({ chat }) => ({ kind: "api_chat" as const, what: chat.title })),
    ...listSettings(header),
    ...header.work_lists.map(({ title }) => ({ kind: "work_list" as const, what: title })),
    ...(Array.isArray(servers) ? servers : []).map((name) => ({
      kind: "mcp_server" as const,
      what: String(name),
    })),
    ...files.flatMap(({ name, missing }) =>
      missing
        .filter(({ kind }) => kind === "command")
        .map(({ detail }) => ({ kind: "project_command" as const, what: `${name}: ${detail}` })),
    ),
  ];
}
