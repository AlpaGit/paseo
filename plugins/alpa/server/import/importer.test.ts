import { mkdtempSync, rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { Look, Run } from "../../shared/import/contracts.js";
import { DRAFT_KEY } from "../../shared/switch/contracts.js";
import { FakeA1pa, FakeHost, newImporter, wake } from "./fakes.js";
import type { Importer } from "./importer.js";
import { agentIdOf, workspaceIdOf } from "./plan.js";
import type { Entry } from "./timeline.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "alpa-importer-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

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
  const [a1pa, host] = [new FakeA1pa(home), new FakeHost(home)];
  const importer = newImporter(a1pa, host, home);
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
  const [a1pa, host] = [new FakeA1pa(home), new FakeHost(home)];
  const before = newImporter(a1pa, host, home);
  await finish(before, () => before.start({ except: [] }, []));
  const importer = newImporter(a1pa, host, home);

  a1pa.written = [];
  await finish(importer, () => importer.start({ except: [] }, []));
  expect(a1pa.written).toEqual(["room"]);
  expect(host.texts("root")).toEqual(["Fix it", "Done", "plugin"]);
  expect(host.schedules.size).toBe(1);
});

test("what a1pa added since the last import joins the chat it belongs to", async () => {
  const [a1pa, host] = [new FakeA1pa(home), new FakeHost(home)];
  const importer = newImporter(a1pa, host, home);
  await finish(importer, () => importer.start({ except: [] }, []));
  a1pa.chats[0]?.said.push(["user", "And this"]);
  const run = await finish(importer, () => importer.start({ except: [] }, []));
  expect(run.total).toBe(1);
  expect(host.texts("root")).toEqual(["Fix it", "Done", "plugin", "And this"]);
});

test("a chat gone on with here, or deleted here, is left as the user made it", async () => {
  const [a1pa, host] = [new FakeA1pa(home), new FakeHost(home)];
  const importer = newImporter(a1pa, host, home);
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
  const [a1pa, host] = [new FakeA1pa(home), new FakeHost(home)];
  const cut = newImporter(a1pa, host, home);
  host.cut = "save";
  a1pa.chats.push({ id: "unwanted", said: [["user", "No"]] });
  const failed = await finish(cut, () => cut.start({ except: ["unwanted"] }, []));
  expect(failed).toMatchObject({ error: "the disk is full", interrupted: true });

  host.cut = null;
  const importer = newImporter(a1pa, host, home);
  const run = await finish(importer, () => importer.goOn([]));
  expect(run).toMatchObject({ error: null, interrupted: false });
  expect(host.texts("root")).toEqual(["Fix it", "Done", "plugin"]);
  expect(host.records.size).toBe(2);
});

test("undone, it leaves nothing but the chats and the timers the user took over", async () => {
  const [a1pa, host] = [new FakeA1pa(home), new FakeHost(home)];
  a1pa.chats.push({ id: "kept", said: [["user", "Mine soon"]], more: { wakes: [wake("mine")] } });
  const importer = newImporter(a1pa, host, home);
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
    const [a1pa, host] = [new FakeA1pa(home), new FakeHost(home)];
    const importer = newImporter(a1pa, host, home);
    await finish(importer, () => importer.start({ except: [] }, []));
    a1pa.chats[0]?.said.push(["user", "And this"], ["a1pa", "Done too"]);
    host.cut = cut;
    await finish(importer, () => importer.start({ except: [] }, []));

    host.cut = null;
    const later = newImporter(a1pa, host, home);
    await finish(later, () => later.goOn([]));
    expect(host.texts("root")).toEqual(["Fix it", "Done", "plugin", "And this", "Done too"]);
  },
);

test("a chat the user wrote in before its import was told as done is kept", async () => {
  const [a1pa, host] = [new FakeA1pa(home), new FakeHost(home)];
  const first = newImporter(a1pa, host, home);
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

  const importer = newImporter(a1pa, host, home);
  await finish(importer, () => importer.goOn([]));
  expect(host.texts("root")).toEqual(["Fix it", "Done", "plugin", "Mine"]);
  await finish(importer, () => importer.undo());
  expect([...host.records.keys()]).toEqual([agentIdOf("root")]);
});

test("a result that comes between two imports goes to the row of its call", async () => {
  const [a1pa, host] = [new FakeA1pa(home), new FakeHost(home)];
  const importer = newImporter(a1pa, host, home);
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
  const [a1pa, host] = [new FakeA1pa(home), new FakeHost(home)];
  const importer = newImporter(a1pa, host, home);
  await finish(importer, () => importer.start({ except: [] }, []));
  host.shared.add(workspaceIdOf("root"));
  await finish(importer, () => importer.undo());
  expect(host.records.size).toBe(0);
  expect([...host.workspaces]).toEqual([workspaceIdOf("root")]);
});

test("a message sent while the import is undone keeps its chat", async () => {
  const [a1pa, host] = [new FakeA1pa(home), new FakeHost(home)];
  a1pa.chats.push({ id: "later", said: [["user", "Hello"]] });
  const importer = newImporter(a1pa, host, home);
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
  const [a1pa, host] = [new FakeA1pa(home), new FakeHost(home)];
  host.cutSchedule = true;
  const cut = newImporter(a1pa, host, home);
  await finish(cut, () => cut.start({ except: [] }, []));
  host.cutSchedule = false;
  const importer = newImporter(a1pa, host, home);
  await finish(importer, () => importer.goOn([]));
  expect([...host.names.values()]).toEqual(["ci"]);

  await finish(importer, () => importer.undo());
  expect(host.schedules.size).toBe(0);
});

const FINAL = { except: [], move: { accounts: new Map(), isFinal: true } };

test("the end of a move brings what changed around the messages, and takes out what a1pa did", async () => {
  const [a1pa, host] = [new FakeA1pa(home), new FakeHost(home)];
  const importer = newImporter(a1pa, host, home);
  const prepare = { except: [], move: { accounts: new Map(), isFinal: false } };
  await finish(importer, () => importer.start(prepare, []));
  // No timer is made while a1pa still runs them.
  expect(host.schedules.size).toBe(0);

  a1pa.chats[0] = { ...a1pa.chats[0], id: "root", said: a1pa.chats[0]?.said ?? [] };
  a1pa.chats[0].more = { title: "Renamed", draft: "Half a sen", wakes: [wake("ci")] };
  a1pa.chats = a1pa.chats.filter(({ id }) => id !== "child");
  await finish(importer, () => importer.start(FINAL, []));
  expect(host.records.get(agentIdOf("root"))).toMatchObject({
    title: "Renamed",
    metadata: { [DRAFT_KEY]: "Half a sen" },
  });
  expect(host.records.has(agentIdOf("child"))).toBe(false);
  expect(host.texts("root")).toEqual(["Fix it", "Done", "plugin"]);
  // Again, as after a stop: the same ones, once.
  await finish(importer, () => importer.start(FINAL, []));
  expect([...host.schedules.values()]).toEqual(["paused"]);
});

test("a chat gone on with in both apps keeps both, at the next move", async () => {
  const [a1pa, host] = [new FakeA1pa(home), new FakeHost(home)];
  const importer = newImporter(a1pa, host, home);
  await finish(importer, () => importer.start(FINAL, []));
  await host.write(agentIdOf("root"), [
    { item: { type: "user_message", text: "Mine" }, provider: "claude", timestamp: "" },
  ]);
  a1pa.chats[0]?.said.push(["user", "Theirs"]);
  await finish(importer, () => importer.start(FINAL, []));
  await finish(importer, () => importer.start(FINAL, []));
  const texts = host.texts("root").filter((text) => text !== "plugin");
  expect(texts).toEqual(["Fix it", "Done", "Mine", "Theirs"]);
});
