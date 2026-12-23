import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { followAskBack, writeAskBack } from "./ask-back.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "alpa-back-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function run([program = "", ...args]: readonly string[]) {
  return spawnSync(program, args, { encoding: "utf8", windowsHide: true });
}

test("Paseo not running, a1pa hears which chats it had taken up", async () => {
  const words = await writeAskBack(home, home);
  const work = ["one", "two"].map((id) => ({ agentId: `agent-${id}`, chatId: id }));
  const journal = { id: "move", work, sent: ["agent-one"] };
  await writeFile(path.join(home, "alpa", "switch.json"), JSON.stringify(journal));
  const { status, stdout } = run(words);
  expect({ status, said: JSON.parse(stdout) }).toEqual({
    status: 3,
    said: { id: "move", went_on: ["one"] },
  });
});

test("Paseo running, it is asked, and a1pa waits until its mark is gone", async () => {
  const words = await writeAskBack(home, home);
  await writeFile(path.join(home, "paseo.pid"), JSON.stringify({ pid: process.pid }));
  // No mark: the work is given back already. Asked before Paseo listens, or while it does.
  expect(run(words).status).toBe(0);
  await new Promise<void>((resolve) => void followAskBack(home, resolve));
  const asked = Promise.withResolvers<void>();
  await followAskBack(home, asked.resolve);
  expect(run(words).status).toBe(0);
  await asked.promise;
  expect(await readdir(path.join(home, "alpa"))).toEqual(["give-back.mjs"]);
});
