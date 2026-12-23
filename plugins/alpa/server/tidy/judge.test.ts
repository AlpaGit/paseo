import { expect, test } from "vitest";
import { judge, type Chat } from "./judge.js";

const chat = (id: string, change: Partial<Chat> = {}): Chat => ({
  id,
  parentId: "root",
  launched: true,
  archivedAt: null,
  lastAt: 0,
  keep: false,
  show: false,
  ...change,
});
const at = (now: number) => ({ now, archiveAfter: 10, deleteAfter: 100 });

test("a pass asks for the next one when the first conversation is due", () => {
  const chats = [chat("a", { lastAt: 5 }), chat("b", { lastAt: 3, archivedAt: 4 })];
  expect(judge(chats, at(10))).toMatchObject({ archive: [], delete: [], nextAt: 15 });
  expect(judge(chats, at(15))).toMatchObject({ archive: ["a"], delete: [], nextAt: 104 });
  expect(judge(chats, at(104))).toMatchObject({ archive: ["a"], delete: ["b"], nextAt: null });
});

test("a tree goes from its leaves up, once its last conversation is due", () => {
  const chats = [
    chat("a", { archivedAt: 0 }),
    chat("b", { parentId: "a", archivedAt: 0 }),
    chat("c", { parentId: "b", archivedAt: 50 }),
  ];
  expect(judge(chats, at(149)).delete).toEqual([]);
  expect(judge(chats, at(150)).delete).toEqual(["c", "b", "a"]);
  // The user wrote in the last one, which is put away too.
  chats[2] = chat("c", { parentId: "b", archivedAt: 50, keep: true });
  expect(judge(chats, at(500)).delete).toEqual([]);
  // Its child is back in the list.
  chats[2] = chat("c", { parentId: "b", show: true });
  expect(judge(chats, at(500))).toMatchObject({ archive: [], delete: [] });
});

test("conversations whose parents loop stay", () => {
  const chats = [chat("a", { parentId: "b" }), chat("b", { parentId: "a" })];
  expect(judge(chats, at(500)).archive).toEqual([]);
});
