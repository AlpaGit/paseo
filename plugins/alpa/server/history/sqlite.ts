type Value = string | number | null;

export interface Statement {
  get<T>(...params: Value[]): T | undefined;
  all<T>(...params: Value[]): T[];
  iterate<T>(...params: Value[]): Iterable<T>;
  run(...params: Value[]): unknown;
}

export interface Database {
  prepare(sql: string): Statement;
  exec(sql: string): void;
  close(): void;
}

interface Sqlite {
  DatabaseSync: new (path: string, options?: { readOnly?: boolean; timeout?: number }) => Database;
}

/** Paseo itself does not start without `node:sqlite`, so it is there. */
export function openDatabase(path: string, options?: { readOnly?: boolean }): Database {
  const sqlite = process.getBuiltinModule("node:sqlite") as unknown as Sqlite;
  return new sqlite.DatabaseSync(path, { ...options, timeout: 5000 });
}
