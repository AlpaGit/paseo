import { Worker } from "node:worker_threads";

type Value = string | number;

/**
 * Runs in the thread. It takes SQL rather than work: the plugin ships as one bundle, which a
 * thread cannot import a part of.
 */
const THREAD_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
const database = new DatabaseSync(workerData.path, { timeout: 5000 });
const statements = new Map();
const prepare = (sql) => {
  if (!statements.has(sql)) statements.set(sql, database.prepare(sql));
  return statements.get(sql);
};
const tasks = {
  exec: ({ sql }) => database.exec(sql),
  run: ({ sql, rows }) => {
    const statement = prepare(sql);
    for (const row of rows) statement.run(...row);
  },
  all: ({ sql, values }) => prepare(sql).all(...values),
  close: () => database.close(),
};
parentPort.on("message", (task) => {
  try {
    parentPort.postMessage({ rows: tasks[task.kind](task) ?? [] });
  } catch (error) {
    parentPort.postMessage({ error: error.message, code: error.errcode ?? 0 });
  }
  if (task.kind === "close") parentPort.close();
});
`;

type Task =
  | { kind: "exec"; sql: string }
  | { kind: "run"; sql: string; rows: Value[][] }
  | { kind: "all"; sql: string; values: Value[] }
  | { kind: "close" };

type Answer = { rows: unknown[] } | { error: string; code: number };

/** SQLITE_CORRUPT and SQLITE_NOTADB. */
const DAMAGED_CODES = new Set([11, 26]);

export class IndexFileError extends Error {
  readonly isDamaged: boolean;

  constructor(message: string, code: number) {
    super(message);
    this.name = "IndexFileError";
    // The low byte is the error; the others say more about it.
    this.isDamaged = DAMAGED_CODES.has(code & 0xff);
  }
}

interface Waiting {
  resolve(rows: unknown[]): void;
  reject(error: IndexFileError): void;
}

/**
 * The index file, in a thread of its own: a busy disk can hold a write for seconds. One task at a
 * time: every caller waits for its answer before the next.
 */
export class IndexFile {
  private readonly thread: Worker;
  private waiting: Waiting | null = null;

  constructor(path: string) {
    this.thread = new Worker(THREAD_SOURCE, {
      eval: true,
      workerData: { path },
      // Without it, every search logs that Node calls its SQLite experimental.
      execArgv: ["--disable-warning=ExperimentalWarning"],
    });
    this.thread.on("message", (answer: Answer) => {
      if ("rows" in answer) this.waiting?.resolve(answer.rows);
      else this.fail(answer.error, answer.code);
    });
    this.thread.on("error", (error: Error & { errcode?: number }) =>
      this.fail(error.message, error.errcode ?? 0),
    );
    this.thread.on("exit", () => this.fail("The index thread stopped", 0));
  }

  async exec(sql: string): Promise<void> {
    await this.ask({ kind: "exec", sql });
  }

  async run(sql: string, rows: Value[][]): Promise<void> {
    if (rows.length > 0) await this.ask({ kind: "run", sql, rows });
  }

  async all<T>(sql: string, ...values: Value[]): Promise<T[]> {
    return (await this.ask({ kind: "all", sql, values })) as T[];
  }

  async close(): Promise<void> {
    try {
      await this.ask({ kind: "close" });
    } finally {
      await this.thread.terminate();
    }
  }

  private fail(message: string, code: number): void {
    this.waiting?.reject(new IndexFileError(message, code));
  }

  private ask(task: Task): Promise<unknown[]> {
    return new Promise((resolve, reject) => {
      this.waiting = { resolve, reject };
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- A thread has no origin.
      this.thread.postMessage(task);
    });
  }
}
