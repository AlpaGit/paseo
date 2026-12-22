import { expect, test } from "vitest";
import type { NativeSession } from "../../shared/import/contracts.js";
import { headerSchema, type Header } from "./format.js";
import type { KnownChat } from "./ledger.js";
import { agentIdOf, describeProjects, listLeftOut, planImport, toImport } from "./plan.js";

function header(conversations: object[]): Header {
  return headerSchema.parse({
    format: "a1pa-export",
    version: 1,
    files: "/files",
    connectors: [{ id: "g", kind: "google-account", home: "/g" }],
    projects: [{ folder: "/w/app", name: "App" }],
    conversations: conversations.map((chat) => ({
      title: "Chat",
      created: 1,
      updated: 2,
      pages: 5,
      project: "/w/app",
      folders: ["/w/app"],
      ...chat,
    })),
    schedules: [{ id: "s", name: "Old", every: { minutes: 5 }, text: "x" }],
    schedules_unread: 0,
    work_lists: [],
  });
}

const session: NativeSession = { cli: "claude", id: "s-1", home: "/c" };
const known = (chats: Record<string, KnownChat>) => ({ chat: (id: string) => chats[id] });
const NONE = new Set<string>();

test("an agent id is a UUID, the same for the same chat", () => {
  expect(agentIdOf("a")).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
  );
  expect(agentIdOf("a")).toBe(agentIdOf("a"));
  expect(agentIdOf("a")).not.toBe(agentIdOf("b"));
});

test("launchers come before what they launched, under one root whose state they share", () => {
  const plan = planImport(
    header([
      { id: "grandchild", launched_by: "child", created: 1 },
      { id: "child", launched_by: "root", created: 2 },
      { id: "root", created: 3, settled: true },
      { id: "orphan", launched_by: "gone", created: 4 },
    ]),
    new Map(),
  );
  expect(plan.chats.map(({ chat, root, archived }) => [chat.id, root.id, archived])).toEqual([
    ["root", "root", true],
    ["orphan", "orphan", false],
    ["child", "root", true],
    ["grandchild", "root", true],
  ]);
});

test("a chat says how it goes on: its session, its session and the rest, or its history", () => {
  const upto = (pages: number) => ({ connector: "x", id: "s-1", upto: pages, folder: "" });
  const plan = planImport(
    header([
      { id: "whole", session: upto(5) },
      { id: "behind", session: upto(3) },
      { id: "gone", session: upto(5), pick: { connector: "g", model: "gemini" } },
    ]),
    new Map([
      ["whole", session],
      ["behind", session],
    ]),
  );
  expect(plan.chats.map(({ context, provider }) => [context, provider])).toEqual([
    ["session", "claude"],
    ["partial", "claude"],
    ["history", "antigravity"],
  ]);
});

test("a second import takes what is new or went on, never what was deleted or left out", () => {
  const plan = planImport(
    header([
      { id: "same" },
      { id: "grown", pages: 9 },
      { id: "deleted", pages: 9 },
      { id: "new" },
      { id: "left" },
      { id: "left-child", launched_by: "left" },
    ]),
    new Map(),
  );
  const at = (pages: number, removed = false) => ({
    pages,
    seq: 1,
    row: true,
    whole: true,
    removed,
  });
  const ledger = known({ same: at(5), grown: at(5), deleted: at(5, true) });
  const chats = toImport(plan, ledger, new Set(["left"]));
  expect(chats.map(({ chat }) => chat.id)).toEqual(["grown", "new"]);
});

test("the user picks among roots, by project, each with what it brings and where it stands", () => {
  const source = header([
    { id: "root", updated: 9 },
    { id: "child", launched_by: "root", pages: 8 },
    { id: "free", project: undefined, folders: [] },
  ]);
  const at = { pages: 5, seq: 1, row: true, whole: true, removed: false };
  const projects = describeProjects(
    source,
    planImport(source, new Map()),
    known({ root: at, child: at }),
    NONE,
  );
  expect(
    projects.map(({ name, chats }) => [
      name,
      chats.map(({ id, children, state }) => [id, children, state]),
    ]),
  ).toEqual([
    ["", [["free", 0, "new"]]],
    ["App", [["root", 1, "grown"]]],
  ]);
});

test("what has no place here is listed: rooms, goals, ended tasks", () => {
  const source = header([
    { id: "room", title: "Project", room: {} },
    { id: "a", goal: { text: "All green" } },
  ]);
  const plan = planImport(source, new Map());
  expect(plan.chats.map(({ chat }) => chat.id)).toEqual(["a"]);
  expect(listLeftOut(source, plan)).toEqual([
    { id: "room", kind: "room", title: "Project", detail: "5" },
    { id: "a", kind: "goal", title: "Chat", detail: "All green" },
    { id: "s", kind: "ended_schedule", title: "Old", detail: null },
  ]);
});
