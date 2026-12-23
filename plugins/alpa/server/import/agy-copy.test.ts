import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test } from "vitest";
import { copyAgySession } from "./sessions.js";

let root: string;
let home: string;
let source: string;
beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), "alpa-agy-"));
  home = path.join(root, "a1pa");
  source = path.join(home, "conversations", "s.db");
  await mkdir(path.dirname(source), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function openSource(): DatabaseSync {
  const db = new DatabaseSync(source);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF; PRAGMA wal_autocheckpoint = 0");
  db.exec("CREATE TABLE IF NOT EXISTS steps (place INTEGER PRIMARY KEY, n, body)");
  db.exec("CREATE TABLE IF NOT EXISTS total (n INTEGER)");
  return db;
}

const ROWS = 400;

/** Every row says the same number, always of the same size: a copy that says two is two states. */
function setAll(db: DatabaseSync, value: 11 | 12 | 13): void {
  db.exec(`UPDATE steps SET n = ${value}`);
}

function numbersIn(target: string): unknown[] {
  const db = new DatabaseSync(path.join(target, "conversations", "s.db"));
  try {
    return db.prepare("SELECT n, count(*) count FROM steps GROUP BY n").all();
  } finally {
    db.close();
  }
}

test.each([
  ["is folded into the file", "PRAGMA wal_checkpoint(PASSIVE)"],
  [
    "is folded into the file and starts over",
    "PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO total VALUES (1)",
  ],
])("a log that %s while the file is read leaves one state in the copy", async (_, change) => {
  const db = openSource();
  db.exec("BEGIN");
  const insert = db.prepare("INSERT INTO steps VALUES (?, 11, zeroblob(3000))");
  for (let i = 0; i < ROWS; i += 1) insert.run(i);
  db.exec("COMMIT; PRAGMA wal_checkpoint(TRUNCATE)");
  setAll(db, 12);
  const target = path.join(root, "copy");
  const draft = path.join(target, "conversations", "s.db.import");
  let readAtChange = 0;
  const strike = () => {
    readAtChange = existsSync(draft) ? statSync(draft).size : 0;
    if (readAtChange === 0) return void setImmediate(strike);
    setAll(db, 13);
    db.exec(change);
  };
  setImmediate(strike);
  try {
    await copyAgySession({ id: "s", home }, target, 1);
  } finally {
    db.close();
  }
  expect(readAtChange).toBeLessThan(statSync(source).size);
  expect(numbersIn(target)).toEqual([{ n: 13, count: ROWS }]);
});

test("a1pa's folder is the same after a copy, with its session open and once it is closed", async () => {
  const files = async () => {
    const folder = path.dirname(source);
    const names = await readdir(folder);
    // SQLite locks the index of an open log on Windows: its bytes are never read, by us either.
    const read = names.filter((name) => !name.endsWith("-shm"));
    const bytes = await Promise.all(read.map((name) => readFile(path.join(folder, name), "hex")));
    return { names, bytes };
  };
  const db = openSource();
  db.exec("INSERT INTO steps VALUES (1, 11, zeroblob(3000))");
  const open = await files();
  await copyAgySession({ id: "s", home }, path.join(root, "one"));
  expect(await files()).toEqual(open);
  db.close();
  const closed = await files();
  expect(closed.names).toEqual(["s.db"]);
  await copyAgySession({ id: "s", home }, path.join(root, "two"));
  expect(await files()).toEqual(closed);
  expect(numbersIn(path.join(root, "two"))).toEqual([{ n: 11, count: 1 }]);
});

test("a copy that fails leaves nothing half made, and the next one is whole", async () => {
  const db = openSource();
  db.exec("INSERT INTO steps VALUES (1, 11, zeroblob(3000))");
  db.close();
  await mkdir(path.join(home, "brain", "s", "images"), { recursive: true });
  await writeFile(path.join(home, "brain", "s", "images", "one.png"), "png");
  const target = path.join(root, "copy");
  // Its place is taken, as a full disk would refuse it.
  await mkdir(target);
  await writeFile(path.join(target, "brain"), "");
  await expect(copyAgySession({ id: "s", home }, target)).rejects.toThrow();
  expect(await readdir(path.join(target, "conversations"))).toEqual([]);

  await rm(path.join(target, "brain"));
  await copyAgySession({ id: "s", home }, target);
  expect(await readdir(path.join(target, "brain"))).toEqual(["s"]);
  expect(await readFile(path.join(target, "brain", "s", "images", "one.png"), "utf8")).toBe("png");
  expect(numbersIn(target)).toEqual([{ n: 11, count: 1 }]);
});
