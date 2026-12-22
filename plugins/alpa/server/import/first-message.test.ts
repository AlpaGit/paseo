import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test } from "vitest";
import { IMPORT_KEY, type ImportMetadata } from "../../shared/import/contracts.js";
import { prepareFirstMessage } from "./first-message.js";
import type { AgentRecord, SessionHandle } from "./host.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "alpa-import-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function setup(
  imported: Partial<ImportMetadata>,
  copySession: () => Promise<SessionHandle | null>,
  taken = false,
) {
  const metadata: ImportMetadata = {
    id: "a",
    pages: 5,
    context: "session",
    session: { cli: "claude", id: "s-1", home: root },
    first: "waiting",
    ...imported,
  };
  let record: AgentRecord = {
    id: "agent",
    provider: metadata.session?.cli ?? "claude",
    cwd: path.join(root, "work"),
    createdAt: "",
    updatedAt: "",
    labels: {},
    metadata: { [IMPORT_KEY]: metadata },
    lastStatus: "closed",
    persistence: null,
  };
  const segments: string[] = [];
  const host = {
    record: async () => record,
    save: async (next: AgentRecord) => void (record = next),
    startSegment: async (_agentId: string, from: string) => void segments.push(from),
    copySession,
    hasSession: async () => taken,
  };
  const homes = { claude: root, codex: root, antigravity: path.join(root, "agy") };
  return {
    open: () => prepareFirstMessage("agent", host, homes),
    record: () => record,
    segments,
  };
}

const copied: SessionHandle = { provider: "claude", sessionId: "s-2" };

test("the first message resumes a copy of a1pa's session, made once", async () => {
  let copies = 0;
  const chat = setup({}, async () => {
    copies += 1;
    return copied;
  });
  await chat.open();
  await chat.open();
  expect(chat.record().persistence).toEqual(copied);
  expect(copies).toBe(1);
  expect(chat.segments).toEqual([]);
  // a1pa's folder for it was gone: a CLI does not start without one.
  await expect(readdir(chat.record().cwd)).resolves.toEqual([]);
});

test("a session behind its chat is resumed, and the history goes with the first message", async () => {
  const chat = setup({ context: "partial" }, async () => copied);
  await chat.open();
  expect(chat.record().persistence).toEqual(copied);
  expect(chat.segments).toEqual(["a1pa"]);
});

test("with no session left, the history goes with the first message", async () => {
  const chat = setup({}, async () => null);
  await chat.open();
  expect(chat.record().persistence).toBeNull();
  expect(chat.segments).toEqual(["a1pa"]);
});

test("a copy that fails stops the message once, then gives way to the history", async () => {
  const chat = setup({}, () => Promise.reject(new Error("locked")));
  await expect(chat.open()).rejects.toThrow("locked");
  expect(chat.segments).toEqual([]);
  await chat.open();
  expect(chat.segments).toEqual(["a1pa"]);
});

test("an agy session is copied to Paseo's folder while a1pa has it open, and only read there", async () => {
  const home = path.join(root, "a1pa", "antigravity-cli");
  const conversations = path.join(home, "conversations");
  await mkdir(conversations, { recursive: true });
  await mkdir(path.join(home, "brain", "g-1"), { recursive: true });
  await writeFile(path.join(home, "brain", "g-1", "plan.md"), "a plan");
  const source = new DatabaseSync(path.join(conversations, "g-1.db"));
  source.exec(
    "PRAGMA journal_mode = WAL; CREATE TABLE steps (text); INSERT INTO steps VALUES ('one')",
  );
  const before = await readdir(conversations);
  try {
    const chat = setup({ session: { cli: "antigravity", id: "g-1", home } }, async () => null);
    await chat.open();
    expect(chat.record().persistence?.metadata).toEqual({
      pluginProviderPersistence: { version: 1, data: { sessionId: "g-1" } },
    });
    const target = path.join(root, "agy");
    // Written only in a1pa's log so far, and in the copy all the same.
    const copy = new DatabaseSync(path.join(target, "conversations", "g-1.db"));
    expect(copy.prepare("SELECT text FROM steps").all()).toEqual([{ text: "one" }]);
    copy.close();
    expect(await readFile(path.join(target, "brain", "g-1", "plan.md"), "utf8")).toBe("a plan");
    expect(await readdir(conversations)).toEqual(before);
  } finally {
    source.close();
  }
});

test("an agy session another chat here runs on is not copied over", async () => {
  const session = { cli: "antigravity", id: "g-1", home: root } as const;
  const chat = setup({ session }, async () => null, true);
  await chat.open();
  expect(chat.record().persistence).toBeNull();
  expect(chat.segments).toEqual(["a1pa"]);
});
