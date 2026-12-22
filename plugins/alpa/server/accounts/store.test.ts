import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { AccountStore } from "./store.js";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "alpa-store-"));
});
afterEach(() => rm(home, { recursive: true, force: true }));

test("accounts added together under one name each get a folder of their own", async () => {
  const store = new AccountStore(home);
  const added = await Promise.all([1, 2, 3].map(() => store.add("claude", "Work")));
  const ids = added.map(({ id }) => id);
  expect(new Set(ids).size).toBe(3);
  expect((await readdir(path.join(home, "alpa", "accounts"))).sort()).toEqual([...ids].sort());
});

test("a new account never takes the place of a removed one, whose chats still name it", async () => {
  const { id } = await new AccountStore(home).add("claude", "Work");
  await new AccountStore(home).remove(id);
  expect((await new AccountStore(home).add("claude", "Work")).id).not.toBe(id);
});
