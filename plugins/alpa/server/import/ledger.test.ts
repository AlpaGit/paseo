import { mkdtempSync, rmSync } from "node:fs";
import { appendFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Ledger } from "./ledger.js";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "alpa-ledger-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

test.each(['{"t":"chat","id":"b","pa', '{"t":"end"}', "\0\0\0\0"])(
  "a last line cut short (%j) does not take the next one with it",
  async (cut) => {
    const file = path.join(folder, "ledger.jsonl");
    const first = await Ledger.open(folder);
    await first.add({ t: "chat", id: "a", pages: 1, seq: 2 });
    await appendFile(file, cut);

    const second = await Ledger.open(folder);
    await second.add({ t: "chat", id: "c", pages: 3, seq: 4 });

    const third = await Ledger.open(folder);
    expect(third.chatIds()).toEqual(["a", "c"]);
    expect((await readFile(file, "utf8")).endsWith("\n")).toBe(true);
  },
);
