import type { Count, Leftover } from "../../shared/switch/contracts.js";
import { DRAFT_KEY } from "../../shared/switch/contracts.js";
import { answerSchema, type Answer } from "../../shared/decisions/contracts.js";
import { answersText } from "../decisions/for-switch.js";
import type { Conversation, Header } from "../import/format.js";
import type { AgentRecord, ImportHost } from "../import/host.js";
import type { Ledger } from "../import/ledger.js";
import { agentIdOf, workspaceIdOf, type Plan, type PlannedChat } from "../import/plan.js";
import type { PlannedTimer } from "../import/timers.js";
import type { Message, QuestionSet, TimerToStart, Work } from "./journal.js";
import { resumeWords, withFiles } from "./words.js";

/** The conversation a report comes from: `[Title] … chat <id> …`. */
const SENDER = /\bchat ([0-9a-f]{16})\b/iu;

type Asked = Conversation["questions"][number];

/** One that cannot be read here is given again by the user. */
function answerOf({ answer, question }: Asked): Answer | null {
  if (!answer) return null;
  const read = answerSchema.safeParse(
    "own" in answer
      ? { kind: "own", text: answer.own }
      : { kind: "picked", choices: answer.picked },
  );
  if (!read.success) return null;
  const { data } = read;
  const isThere = data.kind === "own" || data.choices.every((at) => at < question.choices.length);
  return isThere ? data : null;
}

/**
 * The calls of `ask` a1pa still holds something of: a question with no answer, or answers that wait
 * for the last one. A secret answer is not said: untold, it is asked again.
 */
function questionSets({ questions }: Conversation): QuestionSet[] {
  const sets = new Map<number, QuestionSet>();
  for (const asked of questions) {
    // Its agent read it, and nothing says what it was.
    if (asked.told && !asked.answer) continue;
    // `listLeftovers` names it.
    if (asked.elsewhere) continue;
    const answer = answerOf(asked);
    const { text, context, choices, multi, blocks } = asked.question;
    const set = sets.get(asked.set) ?? { set: asked.set, next: asked.next ?? null, questions: [] };
    sets.set(asked.set, set);
    set.questions.push({
      question: { text, context, choices, multiple: multi, blocks: blocks && !asked.held },
      answer,
      told: asked.told && answer !== null,
      was: asked.was ?? null,
    });
  }
  return [...sets.values()].filter((one) =>
    one.questions.some(({ answer, told }) => !answer || !told),
  );
}

function isOpen({ questions }: QuestionSet): boolean {
  return questions.some(({ answer }) => !answer);
}

function goalOf({ goal }: Conversation): Work["goal"] {
  if (!goal || goal.state === "done") return null;
  const state = goal.state === "paused" || goal.state === "blocked" ? goal.state : "on";
  return { objective: goal.text, state, reason: goal.why ?? null };
}

/**
 * What each conversation was in the middle of, in the order a1pa would have taken it up: its turn,
 * the reports it had not been given, its questions' answers, then what the user sent.
 */
export function planWork(header: Header, plan: Plan, switchId: string): Work[] {
  const known = new Set(plan.chats.map(({ chat }) => chat.id));
  const work: Work[] = [];
  for (const { chat, root, archived } of plan.chats) {
    const resumed = resumeWords(chat);
    const messages: Message[] = [];
    const sets = questionSets(chat);
    const questions = sets.filter(isOpen);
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
    for (const { questions: given } of sets.filter((set) => !isOpen(set))) {
      const text = answersText(given);
      if (text) add(text, null);
    }
    for (const waiting of [...chat.unsent, ...chat.queue]) {
      add(withFiles(waiting, header.files), null, true);
    }
    const isMoving = resumed !== null || messages.length > 0;
    const goal = goalOf(chat);
    if (!isMoving && questions.length === 0 && !goal) continue;
    // a1pa takes up nothing in a conversation it put away.
    if (archived && !isMoving) continue;
    work.push({
      agentId: agentIdOf(chat.id),
      chatId: chat.id,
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

/** When each wake-up and task runs next: one missed meanwhile runs once, as its chat is at rest. */
export function planTimerStarts(
  timers: readonly PlannedTimer[],
  ledger: Pick<Ledger, "schedule">,
): TimerToStart[] {
  return timers.flatMap(({ key, runsInA1pa, next }) => {
    const scheduleId = ledger.schedule(key);
    return scheduleId && runsInA1pa ? [{ scheduleId, next }] : [];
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
  const inSets = (sets: readonly QuestionSet[]) => sum(sets.map((set) => set.questions.length));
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
      sum(
        chats.map(
          ({ chat }) =>
            [...chat.queue, ...chat.unsent, ...chat.reports].length +
            questionSets(chat).filter((set) => !isOpen(set)).length,
        ),
      ),
      sum(work.map(({ messages: sent }) => sent.length)),
    ),
    countOf(
      "drafts",
      drafts.length,
      drafts.filter(({ chat }) => records.get(chat.id)?.metadata[DRAFT_KEY] !== undefined).length,
    ),
    countOf(
      "questions",
      sum(asked.map(({ chat }) => inSets(questionSets(chat).filter(isOpen)))),
      sum(work.map(({ questions }) => inSets(questions))),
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
    ...plan.chats.flatMap(({ chat }) =>
      chat.questions
        .filter(({ elsewhere, answered }) => elsewhere && !answered)
        .map(({ question }) => ({ kind: "list_question" as const, what: question.text })),
    ),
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
