import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { LoginView } from "../../shared/accounts/contracts.js";
import { startClaudeLogin, startCodexLogin, startGoogleLogin } from "./login-process.js";
import { GOOGLE_TOKEN } from "./gemini-home.js";
import { LoginSessions } from "./login-sessions.js";

const fake = (name: string): [string, string] => [
  process.execPath,
  fileURLToPath(new URL(`../../test/${name}`, import.meta.url)),
];

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), "alpa-login-"));
});
afterEach(() => rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

/** Collects what a sign-in shows, and hands over the next view in the given state. */
function views() {
  const seen: LoginView[] = [];
  const waiters = new Map<LoginView["state"], (view: LoginView) => void>();
  return {
    seen,
    push(view: LoginView) {
      seen.push(view);
      waiters.get(view.state)?.(view);
    },
    next<State extends LoginView["state"]>(state: State) {
      return new Promise<Extract<LoginView, { state: State }>>((resolve) => {
        const known = seen.find((view) => view.state === state);
        const done = (view: LoginView) => resolve(view as Extract<LoginView, { state: State }>);
        if (known) done(known);
        else waiters.set(state, done);
      });
    },
  };
}

function claude(show: ReturnType<typeof views>) {
  return startClaudeLogin({
    command: fake("fake-claude.mjs"),
    env: { ...process.env, CLAUDE_CONFIG_DIR: folder },
    onView: show.push,
  });
}

test("Claude: shows the page, takes its code, and the CLI writes the login", async () => {
  const show = views();
  const login = claude(show);
  expect(await show.next("waiting")).toEqual({
    state: "waiting",
    url: "https://claude.example/cai/oauth/authorize?code=true&state=fake",
    code: null,
    asksCode: true,
  });
  expect(await login.submitCode("good")).toBe("code_format");
  expect(await login.submitCode(" good#state ")).toBeNull();
  await show.next("done");
  expect((await stat(path.join(folder, ".credentials.json"))).isFile()).toBe(true);
});

test("Claude: a refused code says so and ends the sign-in", async () => {
  const show = views();
  const login = claude(show);
  await show.next("waiting");
  expect(await login.submitCode("bad#state")).toBe("code_refused");
  expect(await show.next("failed")).toEqual({ state: "failed", error: "code_refused" });
});

test("Codex: shows a code for any device, then finishes by itself", async () => {
  const show = views();
  startCodexLogin({
    command: fake("fake-codex.mjs"),
    env: { ...process.env, CODEX_HOME: folder },
    method: "code",
    onView: show.push,
  });
  expect(await show.next("waiting")).toMatchObject({
    url: "https://chatgpt.example/device",
    code: "AB12-CD34",
  });
  await show.next("done");
});

test("Codex: says when the account does not allow codes", async () => {
  const show = views();
  startCodexLogin({
    command: fake("fake-codex.mjs"),
    env: { ...process.env, CODEX_HOME: folder, FAKE_DEVICE_CODE_OFF: "1" },
    method: "code",
    onView: show.push,
  });
  expect(await show.next("failed")).toEqual({ state: "failed", error: "device_code_off" });
});

test("Google: shows the page, takes its code, and the token lands in the account's folder", async () => {
  const show = views();
  const login = startGoogleLogin({
    command: fake("fake-agy.mjs"),
    env: { ...process.env, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1" },
    folder,
    method: "code",
    onView: show.push,
  });
  expect(await show.next("waiting")).toMatchObject({
    url: "https://accounts.google.com/o/oauth2/auth?state=fake",
    asksCode: true,
  });
  expect(await login.submitCode("4/good")).toBeNull();
  await show.next("done");
  expect((await stat(path.join(folder, GOOGLE_TOKEN))).isFile()).toBe(true);
});

test("a missing CLI is named as such", async () => {
  const show = views();
  startClaudeLogin({ command: ["no-such-cli-anywhere"], env: process.env, onView: show.push });
  expect(await show.next("failed")).toEqual({ state: "failed", error: "cli_missing" });
});

test("a screen that comes back finds the same sign-in, and its end", async () => {
  const sessions = new LoginSessions();
  let started = 0;
  let publish!: (view: LoginView) => void;
  const start = async (onView: (view: LoginView) => void) => {
    started++;
    publish = onView;
    return {
      submitCode: async () => null,
      cancel: () => onView({ state: "failed", error: "ended" }),
    };
  };
  const phone: LoginView[] = [];
  sessions.follow("claude-work", start, (view) => phone.push(view))();
  const page = { state: "waiting", url: "https://x", code: null, asksCode: true } as const;
  publish(page);
  const back: LoginView[] = [];
  sessions.follow("claude-work", start, (view) => back.push(view));
  publish({ state: "done" });
  expect(started).toBe(1);
  expect(phone).toEqual([{ state: "starting" }]);
  expect(back).toEqual([page, { state: "done" }]);
  expect(await sessions.submitCode("claude-work", "a#b")).toBe("ended");
});
