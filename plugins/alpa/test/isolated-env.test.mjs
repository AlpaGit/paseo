import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { isolatedEnv } from "./isolated-env.mjs";

let root;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "alpa-isolated-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function install(folder, ...names) {
  mkdirSync(path.join(root, folder), { recursive: true });
  for (const name of names) writeFileSync(path.join(root, folder, `${name}.cmd`), "");
  for (const name of names) writeFileSync(path.join(root, folder, name), "");
  return path.join(root, folder);
}

test("a trial reaches the CLIs it names, not the other ones of the user's PATH", () => {
  const [google, claude] = [install("google", "agy", "gh"), install("claude", "claude")];
  const from = { Path: [google, claude].join(path.delimiter), GH_TOKEN: "x", AppData: "C:/real" };
  const env = isolatedEnv({ home: root, real: ["claude"], from });
  const folders = env.PATH.split(path.delimiter);
  expect(folders).toContain(claude);
  expect(folders).not.toContain(google);
  expect(env).toMatchObject({ HOME: root, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1" });
  expect(env.GH_TOKEN).toBeUndefined();
  expect(env.APPDATA.startsWith(root)).toBe(true);
});

test("a CLI installed beside the real agy is refused, unless a fake agy comes first", () => {
  const shared = install("shared", "agy", "claude");
  const input = { home: root, real: ["claude"], from: { PATH: shared } };
  expect(() => isolatedEnv(input)).toThrow(/real agy/);
  const fake = install("fake", "agy");
  expect(isolatedEnv({ ...input, bin: [fake] }).PATH.startsWith(fake)).toBe(true);
});
