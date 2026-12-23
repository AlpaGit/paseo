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
const history = new DatabaseSync(workerData.history, { readOnly: true, timeout: 5000 });
const statements = new Map();
const prepare = (sql, from = database) => {
  if (!statements.has(sql)) statements.set(sql, from.prepare(sql));
  return statements.get(sql);
};
const tasks = {
  exec: ({ sql }) => database.exec(sql),
  write: ({ writes }) => {
    database.exec("BEGIN IMMEDIATE");
    try {
      for (const { sql, rows } of writes) {
        const statement = prepare(sql);
        for (const row of rows) statement.run(...row);
      }
      database.exec("COMMIT");
    } catch (error) {
      if (database.isTransaction) database.exec("ROLLBACK");
      throw error;
    }
  },
  all: ({ sql, values }) => prepare(sql).all(...values),
  read: ({ sql, values }) => prepare(sql, history).all(...values),
  close: () => {
    history.close();
    database.close();
  },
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

/** One statement, run once for each row. */
export interface Write {
  sql: string;
  rows: Value[][];
}

type Task =
  | { kind: "exec"; sql: string }
  | { kind: "write"; writes: Write[] }
  | { kind: "all" | "read"; sql: string; values: Value[] }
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
 * The index file, in a thread of its own: a busy disk can hold a read or a write for seconds. The
 * thread does the tasks in the order they come.
 */
export class IndexFile {
  private readonly thread: Worker;
  private readonly waiting: Waiting[] = [];
  private stopped = false;

  /** `history` is Paseo's database, which the thread only reads. */
  constructor(path: string, history: string) {
    this.thread = new Worker(THREAD_SOURCE, {
      eval: true,
      workerData: { path, history },
      // Without it, every search logs that Node calls its SQLite experimental.
      execArgv: ["--disable-warning=ExperimentalWarning"],
    });
    this.thread.on("message", (answer: Answer) => {
      const first = this.waiting.shift();
      if ("rows" in answer) first?.resolve(answer.rows);
      else first?.reject(new IndexFileError(answer.error, answer.code));
    });
    this.thread.on("error", (error: Error & { errcode?: number }) =>
      this.stop(error.message, error.errcode ?? 0),
    );
    this.thread.on("exit", () => this.stop("The index thread stopped", 0));
  }

  async exec(sql: string): Promise<void> {
    await this.ask({ kind: "exec", sql });
  }

  /** All of it, or nothing. */
  async write(writes: Write[]): Promise<void> {
    await this.ask({ kind: "write", writes });
  }

  async all<T>(sql: string, ...values: Value[]): Promise<T[]> {
    return (await this.ask({ kind: "all", sql, values })) as T[];
  }

  /** From Paseo's database. */
  async read<T>(sql: string, ...values: Value[]): Promise<T[]> {
    return (await this.ask({ kind: "read", sql, values })) as T[];
  }

  async close(): Promise<void> {
    try {
      await this.ask({ kind: "close" });
    } finally {
      await this.thread.terminate();
    }
  }

  private stop(message: string, code: number): void {
    this.stopped = true;
    for (const { reject } of this.waiting.splice(0)) reject(new IndexFileError(message, code));
  }

  private ask(task: Task): Promise<unknown[]> {
    if (this.stopped) return Promise.reject(new IndexFileError("The index thread stopped", 0));
    return new Promise((resolve, reject) => {
      this.waiting.push({ resolve, reject });
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- A thread has no origin.
      this.thread.postMessage(task);
    });
  }
}
