import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { RoomLog } from "../rooms/log.js";
import { RoomsRuntime } from "../rooms/runtime.js";
import { RoomStore } from "../rooms/store.js";
import type { Conversation, Header } from "./format.js";
import type { AgentRecord } from "./host.js";
import { Ledger } from "./ledger.js";
import { agentIdOf } from "./plan.js";
import { findProjectFiles, removeProjectFiles, writeProjectFiles } from "./project-files.js";
import { describeRooms, importRoom, removeRooms } from "./rooms.js";

const { zstdCompressSync } = process.getBuiltinModule("node:zlib") as unknown as {
  zstdCompressSync(text: string): Buffer;
};

let home: string;
let ledger: Ledger;
beforeEach(async () => {
  home = mkdtempSync(path.join(tmpdir(), "alpa-extras-"));
  ledger = await Ledger.open(path.join(home, "import"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const reopen = async () => {
  ledger = await Ledger.open(path.join(home, "import"));
};

async function project(name: string, own?: string): Promise<string> {
  const folder = path.join(home, name);
  await mkdir(path.join(folder, ".a1pa"), { recursive: true });
  await writeFile(
    path.join(folder, ".a1pa", "worktree.toml"),
    '[scripts.test]\nrun = "npm test"\n',
  );
  if (own) await writeFile(path.join(folder, "paseo.json"), own);
  return folder;
}

const target = (folder: string) => path.join(folder, "paseo.json");

test("a project gets its paseo.json only if it has none, and loses it only as it was written", async () => {
  const [plain, edited, own] = [await project("a"), await project("b"), await project("c", "{}")];
  const folders = [plain, edited, own];
  const projects = folders.map((folder) => ({ folder, name: path.basename(folder) }));
  const header = { projects, conversations: [] } as unknown as Header;
  const states = async () => (await findProjectFiles(header, ledger)).map(({ state }) => state);

  expect(await states()).toEqual(["new", "new", "own"]);
  expect(existsSync(target(plain))).toBe(false);
  await writeProjectFiles(folders, ledger);
  expect(JSON.parse(await readFile(target(plain), "utf8"))).toEqual({
    scripts: { test: { command: "npm test" } },
  });
  expect(await readFile(target(own), "utf8")).toBe("{}");

  await writeFile(target(edited), "{ }");
  await reopen();
  expect(await states()).toEqual(["here", "changed", "own"]);
  await removeProjectFiles(ledger);
  expect(folders.map((folder) => existsSync(target(folder)))).toEqual([false, true, true]);
  // Gone by the user's hand rather than ours, it is not made again unasked.
  expect(await states()).toEqual(["removed", "changed", "own"]);
});

const ALICE = "00000000000000aa";
const BOB = "00000000000000bb";
const says = (id: string, title: string, text: string) =>
  ({ kind: "work", text: `[${title}] Chat ${id} says in the room:\n\n${text}` }) as const;

/** The daemon's rooms, on the disk, and a1pa's own room, which goes on. */
function rooms() {
  const directory = path.join(home, "rooms");
  return new RoomsRuntime({
    store: new RoomStore(directory),
    log: new RoomLog(directory),
    notifications: {} as never,
    now: () => 9_000,
    warn: () => undefined,
  });
}

async function bring(runtime: RoomsRuntime, said: { kind: string; text: string }[]) {
  const source = path.join(home, "room.zst");
  const lines = said.map((message, i) => JSON.stringify({ i, at: 1_000 + i, ...message }));
  await writeFile(source, zstdCompressSync(`${lines.join("\n")}\n`));
  const room = {
    id: "00000000000000ff",
    title: "Salon Site",
    created: 500,
    pages: said.length,
    room: { projects: ["D:/site"], with: [BOB], without: [], off: [BOB], read: { [ALICE]: 1 } },
  } as unknown as Conversation;
  const archived = agentIdOf("00000000000000cc");
  await importRoom(room, source, {
    ledger,
    host: {
      record: async (id) => ({ id, archivedAt: id === archived ? "2026" : null }) as AgentRecord,
    },
    rooms: runtime,
    draft: path.join(home, "import", "room.jsonl"),
    projectKeyOf: async () => "site",
  });
  return (await describeRooms([room], ledger, runtime))[0]?.state;
}

const id = agentIdOf("00000000000000ff");
const first = [
  { kind: "user", text: "Hello @alice" },
  says(ALICE, "Alice [v2] Chat about", "Hi\n\nthere"),
  says("00000000000000cc", "Old one", "Bye"),
];

async function postsOf(runtime: RoomsRuntime): Promise<string[]> {
  const { posts } = await runtime.older(id, Infinity);
  return posts.map(
    ({ author, text }) => `${author.kind === "agent" ? author.name : "user"}: ${text}`,
  );
}

test("a room comes with its messages and its members, and grows without doubles", async () => {
  const runtime = rooms();
  expect(await bring(runtime, first)).toBe("here");
  expect(await postsOf(runtime)).toEqual([
    "user: Hello @alice",
    "alice-v2-chat: Hi\n\nthere",
    "old-one: Bye",
  ]);
  const store = new RoomStore(path.join(home, "rooms"));
  await store.load();
  const [afterHello] = (await runtime.older(id, Infinity)).posts.slice(1);
  expect(store.data.rooms).toMatchObject([
    {
      name: "Salon Site",
      projectKey: "site",
      lastPostAt: 1_002,
      added: [agentIdOf(BOB), agentIdOf(ALICE)],
      disconnected: [agentIdOf(BOB)],
      read: { [agentIdOf(ALICE)]: afterHello?.at },
    },
  ]);

  await reopen();
  const later = rooms();
  expect(await bring(later, first)).toBe("here");
  expect(await bring(later, [...first, { kind: "user", text: "More" }])).toBe("here");
  expect((await postsOf(later)).slice(2)).toEqual(["old-one: Bye", "user: More"]);
  expect(await removeRooms(ledger, later)).toEqual(["00000000000000ff"]);
  expect(existsSync(path.join(home, "rooms", `${id}.jsonl`))).toBe(false);
});

test("a room someone spoke in here keeps what was said, through an import and its undoing", async () => {
  const runtime = rooms();
  await bring(runtime, first);
  await runtime.postAsUser(
    { agents: { list: async () => ({ entries: [], pageInfo: { hasMore: false } }) } } as never,
    id,
    "Mine",
  );
  expect(await bring(runtime, [...first, { kind: "user", text: "Theirs" }])).toBe("continued");
  expect((await postsOf(runtime)).at(-1)).toBe("user: Mine");
  expect(await removeRooms(ledger, runtime)).toEqual([]);
  await runtime.remove(id);
  expect(await bring(runtime, first)).toBe("removed");
});

test("a room cut on its way comes whole at the next import", async () => {
  const cut = rooms();
  cut.bring = () => Promise.reject(new Error("cut"));
  await expect(bring(cut, first)).rejects.toThrow("cut");
  await reopen();
  const runtime = rooms();
  expect(await bring(runtime, first)).toBe("here");
  expect(await postsOf(runtime)).toHaveLength(3);
});
