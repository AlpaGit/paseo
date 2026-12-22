import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { CODEX_SETUP } from "./codex-home.js";
import { GEMINI_SETUP, GOOGLE_TOKEN } from "./gemini-home.js";
import { prepareHome, removeHome } from "./shared-home.js";

let root: string;
let user: string;
let account: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "alpa-shared-home-"));
  [user, account] = [path.join(root, "user"), path.join(root, "account")];
  await mkdir(path.join(user, "sessions", "2026"), { recursive: true });
  await writeFile(path.join(user, "sessions", "2026", "thread.jsonl"), "session");
  await writeFile(path.join(user, "config.toml"), "model = 'a'");
  await writeFile(path.join(user, "auth.json"), "the user's login");
  await mkdir(path.join(user, "skills", "review"), { recursive: true });
  await writeFile(path.join(user, "skills", "review", "SKILL.md"), "skill");
});
afterEach(() => rm(root, { recursive: true, force: true }));

const exists = (file: string) =>
  stat(file).then(
    () => true,
    () => false,
  );

test("an account sees the user's sessions, configuration and skills, never their login", async () => {
  await prepareHome(CODEX_SETUP, user, account);
  expect(await readFile(path.join(account, "sessions", "2026", "thread.jsonl"), "utf8")).toBe(
    "session",
  );
  expect(await realpath(path.join(account, "sessions"))).toBe(
    await realpath(path.join(user, "sessions")),
  );
  expect(await readFile(path.join(account, "config.toml"), "utf8")).toBe("model = 'a'");
  expect(await readFile(path.join(account, "skills", "review", "SKILL.md"), "utf8")).toBe("skill");
  expect(await exists(path.join(account, "auth.json"))).toBe(false);
});

test("two chats opening together on a new account both find it ready", async () => {
  await Promise.all([1, 2, 3].map(() => prepareHome(GEMINI_SETUP, user, account)));
  const conversations = path.join("antigravity-cli", "conversations");
  expect(await realpath(path.join(account, conversations))).toBe(
    await realpath(path.join(user, conversations)),
  );
});

test("the newer configuration wins, and a skill the user removed goes", async () => {
  await prepareHome(CODEX_SETUP, user, account);
  await writeFile(path.join(account, "config.toml"), "rewritten by codex");
  await prepareHome(CODEX_SETUP, user, account);
  expect(await readFile(path.join(account, "config.toml"), "utf8")).toBe("rewritten by codex");

  await writeFile(path.join(user, "config.toml"), "model = 'b'");
  const later = new Date(Date.now() + 60_000);
  await utimes(path.join(user, "config.toml"), later, later);
  await rm(path.join(user, "skills", "review"), { recursive: true });
  await prepareHome(CODEX_SETUP, user, account);
  expect(await readFile(path.join(account, "config.toml"), "utf8")).toBe("model = 'b'");
  expect(await exists(path.join(account, "skills", "review"))).toBe(false);
});

test("removing an account leaves the user's sessions and skills", async () => {
  await prepareHome(CODEX_SETUP, user, account);
  await writeFile(path.join(account, "auth.json"), "login");
  await removeHome(CODEX_SETUP, account);
  expect(await exists(account)).toBe(false);
  expect(await exists(path.join(user, "sessions", "2026", "thread.jsonl"))).toBe(true);
  expect(await exists(path.join(user, "skills", "review", "SKILL.md"))).toBe(true);
});

test("sessions an account kept for itself survive its removal, its login does not", async () => {
  await mkdir(path.join(account, "sessions"), { recursive: true });
  await writeFile(path.join(account, "sessions", "own.jsonl"), "own");
  await prepareHome(CODEX_SETUP, user, account);
  await writeFile(path.join(account, "auth.json"), "login");
  await removeHome(CODEX_SETUP, account);
  expect(await exists(path.join(account, "sessions", "own.jsonl"))).toBe(true);
  expect(await exists(path.join(account, "auth.json"))).toBe(false);
});

test("Google accounts share sessions and MCP servers, each with its own token", async () => {
  const session = path.join("antigravity-cli", "conversations", "id.db");
  await mkdir(path.join(user, "antigravity-cli", "conversations"), { recursive: true });
  await mkdir(path.join(user, "config"));
  await writeFile(path.join(user, session), "session");
  await writeFile(path.join(user, GOOGLE_TOKEN), "the user's token");
  await writeFile(path.join(user, "config", "mcp_config.json"), "servers");
  await prepareHome(GEMINI_SETUP, user, account);
  expect(await readFile(path.join(account, session), "utf8")).toBe("session");
  expect(await readFile(path.join(account, "config", "mcp_config.json"), "utf8")).toBe("servers");
  expect(await exists(path.join(account, GOOGLE_TOKEN))).toBe(false);

  await writeFile(path.join(account, GOOGLE_TOKEN), "token");
  await removeHome(GEMINI_SETUP, account);
  expect(await exists(account)).toBe(false);
  expect(await exists(path.join(user, session))).toBe(true);
});

const LINK = process.platform === "win32" ? "junction" : "dir";

test("a removal follows no link, not even one the user made", async () => {
  await prepareHome(CODEX_SETUP, user, account);
  await mkdir(path.join(account, "deep", "er"), { recursive: true });
  await symlink(user, path.join(account, "deep", "er", "all"), LINK);
  await removeHome(CODEX_SETUP, account);
  expect(await exists(account)).toBe(false);
  expect(await readFile(path.join(user, "auth.json"), "utf8")).toBe("the user's login");
  expect(await exists(path.join(user, "sessions", "2026", "thread.jsonl"))).toBe(true);
});

test("an account folder that is itself a link, or holds one on the way, costs the user nothing", async () => {
  await symlink(user, account, LINK);
  await removeHome(CODEX_SETUP, account);
  expect(await readFile(path.join(user, "auth.json"), "utf8")).toBe("the user's login");
  expect(await exists(account)).toBe(false);

  await mkdir(path.join(user, "antigravity-cli"));
  await writeFile(path.join(user, GOOGLE_TOKEN), "the user's token");
  await mkdir(account);
  await symlink(path.join(user, "antigravity-cli"), path.join(account, "antigravity-cli"), LINK);
  await removeHome(GEMINI_SETUP, account);
  expect(await readFile(path.join(user, GOOGLE_TOKEN), "utf8")).toBe("the user's token");
  expect(await exists(account)).toBe(false);
});
