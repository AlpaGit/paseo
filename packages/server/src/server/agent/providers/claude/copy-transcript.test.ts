import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createTempDirSync, removeTempDirSync } from "../../../../test-utils/temp-dir.js";
import { copyClaudeTranscript } from "./copy-transcript.js";

const SOURCE = "11111111-1111-4111-8111-111111111111";
const [FIRST, REPLY, SECOND] = [
  "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333",
  "44444444-4444-4444-8444-444444444444",
];
let folder: string;
let transcript: string;

beforeEach(() => {
  folder = createTempDirSync("claude-copy-");
  transcript = path.join(folder, `${SOURCE}.jsonl`);
});
afterEach(() => removeTempDirSync(folder));

function line(type: "user" | "assistant", uuid: string, parentUuid: string | null): string {
  const message = { role: type, content: [{ type: "text", text: `${type} été` }] };
  return `${JSON.stringify({ type, uuid, parentUuid, sessionId: SOURCE, cwd: folder, message })}\n`;
}

function copiedIds(sessionId: string): string[] {
  const text = readFileSync(path.join(folder, `${sessionId}.jsonl`), "utf8");
  return text
    .split("\n")
    .filter(Boolean)
    .map((entry) => JSON.parse(entry).uuid);
}

test("copies a session at work up to its last whole entry and leaves it as it was", async () => {
  const text = `${line("user", FIRST, null)}${line("assistant", REPLY, FIRST)}{"type":"user","uu`;
  writeFileSync(transcript, text);

  const copy = await copyClaudeTranscript(transcript, null);

  expect(copy).not.toBe(SOURCE);
  expect(copiedIds(copy)).toEqual([FIRST, REPLY]);
  expect(readFileSync(transcript, "utf8")).toBe(text);
});

test("stops the copy before the prompt it is given", async () => {
  writeFileSync(
    transcript,
    line("user", FIRST, null) + line("assistant", REPLY, FIRST) + line("user", SECOND, REPLY),
  );

  expect(copiedIds(await copyClaudeTranscript(transcript, SECOND))).toEqual([FIRST, REPLY]);
});

test.each([
  ["the prompt to stop before is not in the session", line("user", FIRST, null), SECOND],
  ["the session holds no message yet", '{"type":"api-request-route"}\n', null],
])("leaves no copy behind when %s", async (_case, text, before) => {
  writeFileSync(transcript, text);

  await expect(copyClaudeTranscript(transcript, before)).rejects.toThrow();
  expect(readdirSync(folder)).toEqual([`${SOURCE}.jsonl`]);
});
