import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AccountState } from "../../shared/accounts/contracts.js";
import { GOOGLE_TOKEN } from "./gemini-home.js";
import { followSignedInAccount, isGoogleSignedIn } from "./google.js";
import { GEMINI_DIR_FALLBACK_ENV } from "./logins.js";
import { AccountStore } from "./store.js";

let home: string;
let store: AccountStore;
let env: NodeJS.ProcessEnv;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "alpa-google-"));
  store = new AccountStore(home);
  env = { HOME: home, USERPROFILE: home };
});
afterEach(() => rm(home, { recursive: true, force: true }));

function reading(state: AccountState) {
  return { key: null, email: null, plan: null, state, windows: [], readAt: null };
}

test("an added account is signed in once its folder holds a token", async () => {
  const account = await store.add("google", "Work");
  const context = { host: null, store, env };
  expect(await isGoogleSignedIn(account, reading("unknown"), context)).toBe(false);
  const token = path.join(store.folder(account.id), GOOGLE_TOKEN);
  await mkdir(path.dirname(token), { recursive: true });
  await writeFile(token, "{}");
  expect(await isGoogleSignedIn(account, reading("unknown"), context)).toBe(true);
});

test("the models come from a signed-in account only while agy itself is signed out", async () => {
  const account = await store.add("google", "Work");
  await store.setReading(account.id, reading("ready"));
  await store.setReading("google", reading("signed_out"));
  expect(await followSignedInAccount(store, env)).toBe(true);
  expect(env[GEMINI_DIR_FALLBACK_ENV]).toBe(store.folder(account.id));
  expect(await followSignedInAccount(store, env)).toBe(false);

  await store.setReading("google", reading("ready"));
  expect(await followSignedInAccount(store, env)).toBe(true);
  expect(env[GEMINI_DIR_FALLBACK_ENV]).toBeUndefined();
});
