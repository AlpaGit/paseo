import { randomUUID } from "node:crypto";
import type { Timer } from "../../shared/import/contracts.js";
import { chatConfig, type ProviderEntry } from "./catalog.js";
import type { Every, Header } from "./format.js";
import type { Cadence, ImportHost } from "./host.js";
import type { Ledger } from "./ledger.js";
import { agentIdOf, cliOf, type Plan } from "./plan.js";

type NewSchedule = Omit<Parameters<ImportHost["createPausedSchedule"]>[0], "mark">;

export interface PlannedTimer {
  /** Names it from one import to the next. */
  key: string;
  kind: Timer["kind"];
  name: string;
  /** The chat it wakes, by its a1pa id. */
  chatId: string | null;
  chat: string | null;
  every: Every;
  runsInA1pa: boolean;
  /** When it next runs there. */
  next: number | null;
  schedule: NewSchedule;
}

function cadenceOf(every: Every): Cadence {
  if ("cron" in every) return { type: "cron", expression: every.cron };
  return { type: "every", everyMs: every.minutes * 60_000 };
}

function limits({ left, until }: { left?: number; until?: number }) {
  return {
    maxRuns: left ?? null,
    expiresAt: until === undefined ? null : new Date(until).toISOString(),
  };
}

/** a1pa's wake-ups and scheduled tasks that still have a run to come. */
export function planTimers(
  header: Header,
  plan: Plan,
  catalog: readonly ProviderEntry[],
  home: string,
): PlannedTimer[] {
  const timers: PlannedTimer[] = [];
  for (const { chat, archived } of plan.chats) {
    // An archived agent takes no wake-up; a1pa wakes none that is settled either.
    if (archived) continue;
    for (const wake of chat.wakes) {
      timers.push({
        key: `wake:${chat.id}:${wake.name}`,
        kind: "wake",
        name: wake.name,
        chatId: chat.id,
        chat: chat.title,
        every: wake.every,
        runsInA1pa: !wake.paused,
        next: wake.next ?? null,
        schedule: {
          prompt: wake.text,
          target: { type: "agent", agentId: agentIdOf(chat.id) },
          ...limits(wake),
        },
      });
    }
  }
  for (const task of header.schedules) {
    // Ended, or never given its instruction.
    if (task.next === undefined || !task.text.trim()) continue;
    const provider = cliOf(header, task.pick?.connector);
    timers.push({
      key: `task:${task.id}`,
      kind: "task",
      name: task.name,
      chatId: null,
      chat: null,
      every: task.every,
      runsInA1pa: !task.paused,
      next: task.next,
      schedule: {
        prompt: task.text,
        target: {
          type: "new-agent",
          config: {
            provider,
            cwd: task.folders[0] ?? home,
            title: task.name,
            archiveOnFinish: task.settle,
            ...chatConfig(provider, task.pick, task.mode, catalog),
          },
        },
        ...limits(task),
      },
    });
  }
  return timers;
}

/**
 * Creates those not here yet, paused: a1pa still runs them, and two apps would do the work twice.
 * Each is made under a mark the ledger has first, so after a cut it is found again, and no other
 * schedule is taken for it.
 */
export async function importTimers(
  timers: readonly PlannedTimer[],
  ledger: Ledger,
  host: Pick<ImportHost, "createPausedSchedule" | "finishSchedule" | "findSchedule">,
): Promise<void> {
  for (const { key, name, chatId, schedule, every } of timers) {
    const known = chatId === null ? null : ledger.chat(chatId);
    if (chatId !== null && (!known?.whole || known.removed)) continue;
    if (!ledger.schedule(key)) {
      let mark = ledger.mark(key);
      let id = mark ? await host.findSchedule(mark) : null;
      if (!id) {
        mark = `a1pa-import:${randomUUID()}`;
        await ledger.add({ t: "scheduling", key, mark });
        id = await host.createPausedSchedule({ mark, ...schedule });
      }
      await ledger.add({ t: "schedule", key, id });
    }
    const mark = ledger.mark(key);
    if (mark) await host.finishSchedule(mark, { name, cadence: cadenceOf(every) });
  }
}

/** Removes those the user has not resumed here, and answers their keys. */
export async function removeTimers(
  ledger: Ledger,
  host: Pick<ImportHost, "findSchedule" | "scheduleStatus" | "removeSchedule">,
): Promise<string[]> {
  const removed: string[] = [];
  for (const key of ledger.timerKeys()) {
    const mark = ledger.mark(key);
    const id = ledger.schedule(key) ?? (mark ? await host.findSchedule(mark) : null);
    const status = id ? await host.scheduleStatus(id) : null;
    // One resumed here is at work here: it stays with what it works on.
    if (status === "active" && ledger.schedule(key)) continue;
    if (id && status) await host.removeSchedule(id);
    removed.push(key);
  }
  return removed;
}

export async function describeTimers(
  timers: readonly PlannedTimer[],
  ledger: Ledger,
  host: Pick<ImportHost, "scheduleStatus">,
): Promise<Timer[]> {
  return Promise.all(
    timers.map(async ({ key, kind, name, chat, every, runsInA1pa }): Promise<Timer> => {
      const scheduleId = ledger.schedule(key) ?? null;
      const status = scheduleId ? await host.scheduleStatus(scheduleId) : null;
      return { scheduleId, kind, name, chat, cadence: every, runsInA1pa, status };
    }),
  );
}
