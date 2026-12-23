import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { Look, Run } from "../../shared/import/contracts.js";
import type { ExportRequest } from "./a1pa.js";
import { headerSchema, type Kind } from "./format.js";
import type { AgentRecord, ImportHost, ScheduleStatus } from "./host.js";
import { Importer } from "./importer.js";
import { agentIdOf, workspaceIdOf } from "./plan.js";
import type { Entry } from "./timeline.js";

const AT = Date.parse("2026-12-01T10:00:00.000Z");
const { zstdCompressSync } = process.getBuiltinModule("node:zlib") as unknown as {
  zstdCompressSync(text: string): Buffer;
};

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "alpa-importer-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

interface Chat {
  id: string;
  said: [Kind, string][];
  more?: object;
}

/** a1pa, as its export shows it: chats that can go on between two imports. */
class FakeA1pa {
  chats: Chat[] = [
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
        folders: [home],
        project: home,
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

function wake(name: string) {
  return { name, every: { minutes: 10 }, text: "Look." };
}

/** The daemon's side, in memory. */
class FakeHost implements ImportHost {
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
    return { cwd: input.cwd ?? home, createdProjectId: null };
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
  isBusy = () => false;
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
  resumeSchedule = async (id: string) => void this.schedules.set(id, "active");
  removeSchedule = async (id: string) => void this.schedules.delete(id);
  beforeOpen = () => () => undefined;

  texts(chat: string): string[] {
    return (this.histories.get(agentIdOf(chat)) ?? []).map(({ item }) =>
      "text" in item ? item.text : item.type,
    );
  }
}

function newImporter(a1pa: FakeA1pa, host: FakeHost): Importer {
  return new Importer({
    host: () => host,
    exportFromA1pa: a1pa.export,
    accounts: async () => [],
    home,
    cliHomes: { claude: home, codex: home, antigravity: home },
    now: () => AT,
  });
}

/** Runs `start`, and answers how it ended. */
async function finish(importer: Importer, start: () => Promise<void>): Promise<Run> {
  await start();
  const ended = Promise.withResolvers<Run>();
  const stop = importer.follow((run) => {
    if (run.phase === "idle") ended.resolve(run);
  });
  const run = await ended.promise;
  stop();
  return run;
}

function found(look: Look) {
  if (look.state !== "found") throw new Error(`Expected chats, got ${look.state}`);
  return look.found;
}

test("a first import brings chats, their children and their wake-ups, paused", async () => {
  const [a1pa, host] = [new FakeA1pa(), new FakeHost()];
  const importer = newImporter(a1pa, host);
  const run = await finish(importer, () => importer.start({ except: [] }, []));
  expect(run).toMatchObject({ error: null, interrupted: false, done: 2, total: 2 });

  expect(host.texts("root")).toEqual(["Fix it", "Done", "plugin"]);
  const child = host.records.get(agentIdOf("child"));
  expect(child).toMatchObject({
    workspaceId: workspaceIdOf("root"),
    labels: { "paseo.parent-agent-id": agentIdOf("root") },
    persistence: null,
  });
  expect(host.records.has(agentIdOf("room"))).toBe(false);
  const { timers, left } = found(await importer.look([]));
  expect(timers).toMatchObject([{ name: "ci", status: "paused", runsInA1pa: true }]);
  expect(left).toEqual([]);
});

test("a second import, in another run of the daemon, makes nothing twice", async () => {
  const [a1pa, host] = [new FakeA1pa(), new FakeHost()];
  const before = newImporter(a1pa, host);
  await finish(before, () => before.start({ except: [] }, []));
  const importer = newImporter(a1pa, host);

  a1pa.written = [];
  await finish(importer, () => importer.start({ except: [] }, []));
  expect(a1pa.written).toEqual(["room"]);
  expect(host.texts("root")).toEqual(["Fix it", "Done", "plugin"]);
  expect(host.schedules.size).toBe(1);
});

test("what a1pa added since the last import joins the chat it belongs to", async () => {
  const [a1pa, host] = [new FakeA1pa(), new FakeHost()];
  const importer = newImporter(a1pa, host);
  await finish(importer, () => importer.start({ except: [] }, []));
  a1pa.chats[0]?.said.push(["user", "And this"]);
  const run = await finish(importer, () => importer.start({ except: [] }, []));
  expect(run.total).toBe(1);
  expect(host.texts("root")).toEqual(["Fix it", "Done", "plugin", "And this"]);
});

test("a chat gone on with here, or deleted here, is left as the user made it", async () => {
  const [a1pa, host] = [new FakeA1pa(), new FakeHost()];
  const importer = newImporter(a1pa, host);
  await finish(importer, () => importer.start({ except: [] }, []));
  const mine: Entry = {
    item: { type: "user_message", text: "Mine" },
    provider: "claude",
    timestamp: "",
  };
  await host.write(agentIdOf("root"), [mine]);
  await host.remove(agentIdOf("child"));
  for (const { said } of a1pa.chats) said.push(["user", "Later"]);

  await finish(importer, () => importer.start({ except: [] }, []));
  expect(host.texts("root")).toEqual(["Fix it", "Done", "plugin", "Mine"]);
  expect(host.records.has(agentIdOf("child"))).toBe(false);
  const [project] = found(await importer.look([])).projects;
  expect(project?.chats).toMatchObject([{ id: "root", state: "continued" }]);
});

test("an import cut in the middle of a chat is finished later, that chat whole and once", async () => {
  const [a1pa, host] = [new FakeA1pa(), new FakeHost()];
  const cut = newImporter(a1pa, host);
  host.cut = "save";
  a1pa.chats.push({ id: "unwanted", said: [["user", "No"]] });
  const failed = await finish(cut, () => cut.start({ except: ["unwanted"] }, []));
  expect(failed).toMatchObject({ error: "the disk is full", interrupted: true });

  host.cut = null;
  const importer = newImporter(a1pa, host);
  const run = await finish(importer, () => importer.goOn([]));
  expect(run).toMatchObject({ error: null, interrupted: false });
  expect(host.texts("root")).toEqual(["Fix it", "Done", "plugin"]);
  expect(host.records.size).toBe(2);
});

test("undone, it leaves nothing but the chats and the timers the user took over", async () => {
  const [a1pa, host] = [new FakeA1pa(), new FakeHost()];
  a1pa.chats.push({ id: "kept", said: [["user", "Mine soon"]], more: { wakes: [wake("mine")] } });
  const importer = newImporter(a1pa, host);
  await finish(importer, () => importer.start({ except: [] }, []));
  await host.write(agentIdOf("kept"), []);
  host.histories.get(agentIdOf("kept"))?.push({
    item: { type: "user_message", text: "Go on" },
    provider: "claude",
    timestamp: "",
  });
  const mine = [...host.names].find(([, name]) => name === "mine")?.[0] ?? "";
  await host.resumeSchedule(mine);

  await finish(importer, () => importer.undo());
  expect([...host.records.keys()]).toEqual([agentIdOf("kept")]);
  expect([...host.workspaces]).toEqual([workspaceIdOf("kept")]);
  expect([...host.schedules]).toEqual([[mine, "active"]]);
  // Taken back, the others can come again.
  const [project] = found(await importer.look([])).projects;
  expect(project?.chats.map(({ id, state }) => [id, state])).toEqual([
    ["root", "new"],
    ["kept", "continued"],
  ]);
});

test.each(["before write", "after write"] as const)(
  "new messages cut %s come once, at the next import",
  async (cut) => {
    const [a1pa, host] = [new FakeA1pa(), new FakeHost()];
    const importer = newImporter(a1pa, host);
    await finish(importer, () => importer.start({ except: [] }, []));
    a1pa.chats[0]?.said.push(["user", "And this"], ["a1pa", "Done too"]);
    host.cut = cut;
    await finish(importer, () => importer.start({ except: [] }, []));

    host.cut = null;
    const later = newImporter(a1pa, host);
    await finish(later, () => later.goOn([]));
    expect(host.texts("root")).toEqual(["Fix it", "Done", "plugin", "And this", "Done too"]);
  },
);

test("a chat the user wrote in before its import was told as done is kept", async () => {
  const [a1pa, host] = [new FakeA1pa(), new FakeHost()];
  const first = newImporter(a1pa, host);
  await finish(first, () => first.start({ except: [] }, []));
  // The ledger as a cut leaves it: without the line that says this chat is whole.
  const ledger = path.join(home, "alpa", "import", "ledger.jsonl");
  const lines = (await readFile(ledger, "utf8")).split("\n");
  const told = lines.filter((line) => !/"t":"(chat|end)"/u.test(line));
  await writeFile(ledger, told.join("\n"));
  const mine: Entry = {
    item: { type: "user_message", text: "Mine" },
    provider: "claude",
    timestamp: "",
  };
  await host.write(agentIdOf("root"), [mine]);

  const importer = newImporter(a1pa, host);
  await finish(importer, () => importer.goOn([]));
  expect(host.texts("root")).toEqual(["Fix it", "Done", "plugin", "Mine"]);
  await finish(importer, () => importer.undo());
  expect([...host.records.keys()]).toEqual([agentIdOf("root")]);
});

test("a result that comes between two imports goes to the row of its call", async () => {
  const [a1pa, host] = [new FakeA1pa(), new FakeHost()];
  const importer = newImporter(a1pa, host);
  a1pa.chats[0]?.said.push(["user", "Test it"], ["tool", 'Bash {"command":"npm test"}']);
  await finish(importer, () => importer.start({ except: [] }, []));
  a1pa.chats[0]?.said.push(["echo", "42 passed"]);
  await finish(importer, () => importer.start({ except: [] }, []));

  const calls = (host.histories.get(agentIdOf("root")) ?? []).filter(
    ({ item }) => item.type === "tool_call",
  );
  expect(calls).toMatchObject([
    { turnId: "a1pa-2", item: { callId: "a1pa-3", status: "canceled" } },
    { turnId: "a1pa-2", item: { callId: "a1pa-3", status: "completed" } },
  ]);
});

test("undone, it leaves a workspace where the user has put something", async () => {
  const [a1pa, host] = [new FakeA1pa(), new FakeHost()];
  const importer = newImporter(a1pa, host);
  await finish(importer, () => importer.start({ except: [] }, []));
  host.shared.add(workspaceIdOf("root"));
  await finish(importer, () => importer.undo());
  expect(host.records.size).toBe(0);
  expect([...host.workspaces]).toEqual([workspaceIdOf("root")]);
});

test("a message sent while the import is undone keeps its chat", async () => {
  const [a1pa, host] = [new FakeA1pa(), new FakeHost()];
  a1pa.chats.push({ id: "later", said: [["user", "Hello"]] });
  const importer = newImporter(a1pa, host);
  await finish(importer, () => importer.start({ except: [] }, []));
  const later = agentIdOf("later");
  // The first chat is gone, and the user writes in another that was untouched when it began.
  host.meanwhile = () => {
    host.meanwhile = null;
    host.histories.get(later)?.push({
      item: { type: "user_message", text: "Mine" },
      provider: "claude",
      timestamp: "",
    });
  };
  await finish(importer, () => importer.undo());
  expect([...host.records.keys()]).toEqual([later]);
  expect(host.texts("later")).toEqual(["Hello", "plugin", "Mine"]);
});

test("a wake-up cut while it was made is found again by its own mark, and comes once", async () => {
  const [a1pa, host] = [new FakeA1pa(), new FakeHost()];
  host.cutSchedule = true;
  const cut = newImporter(a1pa, host);
  await finish(cut, () => cut.start({ except: [] }, []));
  host.cutSchedule = false;
  const importer = newImporter(a1pa, host);
  await finish(importer, () => importer.goOn([]));
  expect([...host.names.values()]).toEqual(["ci"]);

  await finish(importer, () => importer.undo());
  expect(host.schedules.size).toBe(0);
});
