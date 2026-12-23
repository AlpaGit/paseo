import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ExportRequest } from "./a1pa.js";
import { headerSchema, type Kind } from "./format.js";
import type { AgentRecord, ImportHost, ScheduleState, ScheduleStatus } from "./host.js";
import { Importer } from "./importer.js";
import { agentIdOf } from "./plan.js";
import type { Entry } from "./timeline.js";

/** a1pa and the daemon in memory, for the tests of the import and of the move. */
export const AT = Date.parse("2026-12-01T10:00:00.000Z");
const { zstdCompressSync } = process.getBuiltinModule("node:zlib") as unknown as {
  zstdCompressSync(text: string): Buffer;
};

export interface FakeChat {
  id: string;
  said: [Kind, string][];
  more?: object;
}

/** a1pa, as its export shows it: chats that can go on between two imports. */
export class FakeA1pa {
  constructor(private readonly home: string) {}

  chats: FakeChat[] = [
    {
      id: "root",
      said: [
        ["user", "Fix it"],
        ["a1pa", "Done"],
      ],
      more: { wakes: [wake("ci")] },
    },
    { id: "child", said: [["work", "[Root] A task"]], more: { launched_by: "root" } },
    { id: "room", said: [["user", "Hello all"]], more: { room: {} } },
  ];
  written: string[] = [];
  /** More of what the export says beside the conversations. */
  header: object = {};

  export = async ({ folder, chats }: ExportRequest) => {
    await mkdir(path.join(folder, "messages"), { recursive: true });
    for (const { id, said } of this.chats) {
      if (!chats.includes(id)) continue;
      this.written.push(id);
      const lines = said.map(([kind, text], i) => JSON.stringify({ i, kind, at: AT + i, text }));
      const file = path.join(folder, "messages", `${id}.jsonl.zst`);
      await writeFile(file, zstdCompressSync(`${lines.join("\n")}\n`));
    }
    const header = {
      ...this.header,
      format: "a1pa-export",
      version: 1,
      files: path.join(folder, "files"),
      connectors: [],
      projects: [],
      conversations: this.chats.map(({ id, said, more }) => ({
        id,
        title: id,
        created: AT,
        updated: AT + said.length,
        pages: said.length,
        folders: [this.home],
        project: this.home,
        ...(chats.includes(id)
          ? {
              file: { path: `messages/${id}.jsonl.zst`, pages: said.length, messages: said.length },
            }
          : {}),
        ...more,
      })),
      schedules: [],
      schedules_unread: 0,
      work_lists: [],
    };
    await writeFile(path.join(folder, "export.json"), JSON.stringify(header));
    return headerSchema.parse(header);
  };
}

export function wake(name: string) {
  return { name, every: { minutes: 10 }, text: "Look." };
}

/** The daemon's side, in memory. */
export class FakeHost implements ImportHost {
  constructor(private readonly home: string) {}

  readonly records = new Map<string, AgentRecord>();
  readonly histories = new Map<string, Entry[]>();
  readonly workspaces = new Set<string>();
  readonly schedules = new Map<string, ScheduleStatus>();
  /** Set to stop an import there: before a record is stored, or either side of a write. */
  cut: "save" | "before write" | "after write" | null = null;
  /** Workspaces where the user has something of their own. */
  readonly shared = new Set<string>();

  place = async (input: Parameters<ImportHost["place"]>[0]) => {
    this.workspaces.add(input.workspaceId);
    return { cwd: input.cwd ?? this.home, createdProjectId: null };
  };
  removeWorkspace = async (id: string) => {
    const lived = [...this.records.values()].some(({ workspaceId }) => workspaceId === id);
    return !lived && !this.shared.has(id) && this.workspaces.delete(id);
  };
  removeProject = async () => true;
  write = async (id: string, entries: readonly Entry[]) => {
    if (this.cut === "before write") throw new Error("cut");
    // As Paseo does: a call told again under its id is the same row, one sequence later.
    const history = [...(this.histories.get(id) ?? []), ...entries];
    this.histories.set(id, history);
    if (this.cut === "after write") throw new Error("cut");
    return history.length;
  };
  head = async (id: string) => this.histories.get(id)?.length ?? null;
  record = async (id: string) => this.records.get(id) ?? null;
  save = async (record: AgentRecord) => {
    if (this.cut === "save") throw new Error("the disk is full");
    this.records.set(record.id, record);
  };
  remove = async (id: string) => {
    this.records.delete(id);
    this.histories.delete(id);
  };
  removeStored = this.remove;
  /** What happens as soon as an agent is no longer held by the import. */
  meanwhile: ((agentId: string) => void) | null = null;
  exclusive = async <T>(agentId: string, operation: () => Promise<T>) => {
    const answer = await operation();
    this.meanwhile?.(agentId);
    return answer;
  };
  /** Agents with a session here. */
  readonly open = new Set<string>();
  isBusy = (id: string) => this.open.has(id);
  closeAgent = async (id: string) => void this.open.delete(id);
  hasSession = async () => false;
  copySession = async () => null;
  startSegment = async () => undefined;
  /** Each schedule's name, its mark until it is finished. */
  readonly names = new Map<string, string>();
  cutSchedule = false;
  createPausedSchedule = async ({ mark }: { mark: string }) => {
    const id = `schedule-${this.names.size}`;
    this.names.set(id, mark);
    this.schedules.set(id, "paused");
    if (this.cutSchedule) throw new Error("cut");
    return id;
  };
  findSchedule = async (mark: string) =>
    [...this.names].find(([, name]) => name === mark)?.[0] ?? null;
  finishSchedule = async (mark: string, own: { name: string }) => {
    const id = await this.findSchedule(mark);
    if (id) this.names.set(id, own.name);
  };
  scheduleStatus = async (id: string) => this.schedules.get(id) ?? null;
  pauseSchedule = async (id: string) => void this.schedules.set(id, "paused");
  readonly followed: string[] = [];
  followChild = async (parent: string, child: string) =>
    void this.followed.push(`${parent} ${child}`);
  readonly stopped: string[] = [];
  /** What happens as a turn is stopped. */
  onStop: ((agentId: string) => void) | null = null;
  stopTurn = async (id: string) => {
    this.stopped.push(id);
    this.onStop?.(id);
  };
  setHeartbeatHold = () => () => undefined;
  /** Where a schedule stands, beside its status. */
  readonly progress = new Map<string, Partial<ScheduleState>>();
  listSchedules = async (): Promise<ScheduleState[]> =>
    [...this.schedules].map(([id, status]) => {
      const state = { id, agentId: null, left: null, begun: 0, running: null, agents: [] };
      const next = status === "active" ? (this.nextRuns.get(id) ?? null) : null;
      return Object.assign(state, { next }, this.progress.get(id), { status });
    });
  setAgentIdReader = () => () => undefined;
  /** When each was asked to run next. */
  readonly nextRuns = new Map<string, number | undefined>();
  resumeSchedule = async (id: string, at?: number) => {
    this.nextRuns.set(id, at);
    this.schedules.set(id, "active");
  };
  removeSchedule = async (id: string) => void this.schedules.delete(id);
  beforeOpen = () => () => undefined;

  texts(chat: string): string[] {
    return (this.histories.get(agentIdOf(chat)) ?? []).map(({ item }) =>
      "text" in item ? item.text : item.type,
    );
  }
}

export function newImporter(a1pa: FakeA1pa, host: FakeHost, home: string): Importer {
  return new Importer({
    host: () => host,
    exportFromA1pa: a1pa.export,
    accounts: async () => [],
    home,
    cliHomes: { claude: home, codex: home, antigravity: home },
    now: () => AT,
  });
}
