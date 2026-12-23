import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentToolContext } from "@getpaseo/plugin/server";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ACCOUNT_KEY } from "../../shared/accounts/contracts.js";
import type { ImageKind } from "../../shared/images/contracts.js";
import type { Account, Reading } from "../accounts/store.js";
import { AccountUses } from "../accounts/uses.js";
import { ImageMakers } from "./makers.js";
import type { ImageRequest, Outcome } from "./outcome.js";

type Paseo = AgentToolContext["paseo"];

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "alpa-makers-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const NOW = Date.UTC(2026, 11, 23, 12);
const paseo = { config: { get: async () => ({ config: {} }) } } as unknown as Paseo;
const MADE: Outcome = { kind: "made", bytes: new Uint8Array([1]) };

function login(plan: string) {
  const claims = { "https://api.openai.com/auth": { chatgpt_plan_type: plan } };
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return { tokens: { id_token: `e30.${body}.`, access_token: "secret" } };
}

interface Setup {
  /** Account ids; a Google one is there for its login. */
  google?: string[];
  chatgpt?: Record<string, unknown>;
  /** By account, what its CLI answers each time it is asked. */
  answers?: Record<string, Outcome[]>;
  manualOnly?: string[];
  readings?: Record<string, Partial<Reading>>;
  first?: ImageKind;
  agySignedIn?: boolean;
  /** How long each try takes. */
  tryMs?: number;
}

async function setup(options: Setup) {
  const { google = [], chatgpt = {}, answers = {}, manualOnly = [], readings = {} } = options;
  const folder = (id: string) => path.join(root, id);
  for (const [id, content] of Object.entries(chatgpt)) {
    await mkdir(folder(id), { recursive: true });
    if (content) await writeFile(path.join(folder(id), "auth.json"), JSON.stringify(content));
  }
  const account = (kind: Account["kind"]) => (id: string) => ({
    id,
    kind,
    name: id === kind ? null : id,
    manualOnly: manualOnly.includes(id),
  });
  const accounts: Record<string, Account[]> = {
    google: google.map(account("google")),
    codex: Object.keys(chatgpt).map(account("codex")),
  };
  const asked: string[] = [];
  const waits: number[] = [];
  let statusChecks = 0;
  let time = NOW;
  const answer = async (id: string) => {
    asked.push(id);
    time += options.tryMs ?? 0;
    return answers[id]?.shift() ?? MADE;
  };
  const makers = new ImageMakers({
    store: {
      accounts: async (kind) => accounts[kind!] ?? [],
      reading: async (id) => (readings[id] as Reading | undefined) ?? null,
      limitedUntil: async () => null,
      uses: new AccountUses(),
      folder,
    },
    env: {
      CODEX_HOME: folder("codex"),
      CODEX_API_KEY: "never used",
      GEMINI_API_KEY: "never used",
      USERPROFILE: folder("google"),
      HOME: folder("google"),
    },
    host: () => null,
    readFirst: async () => options.first ?? "google",
    isAgySignedIn: async () => {
      statusChecks += 1;
      return options.agySignedIn ?? true;
    },
    now: () => time,
    wait: async (ms) => waits.push(ms),
    makeCodex: ({ home, env }) => {
      expect(env.CODEX_API_KEY || undefined).toBeUndefined();
      return answer(path.basename(home));
    },
    makeGoogle: (launch) => {
      expect(launch.env.GEMINI_API_KEY || undefined).toBeUndefined();
      const own = path.basename(launch.folder) === ".gemini";
      return answer(own ? "google" : path.basename(launch.folder));
    },
  });
  const make = (metadata = {}, request: Partial<ImageRequest> = {}) =>
    makers.make(
      paseo,
      metadata,
      { prompt: "A kite", size: "auto", start: [], transparent: false, ...request },
      new AbortController().signal,
    );
  return { makers, make, asked, waits, checks: () => statusChecks };
}

const BOTH = { google: ["google", "g2"], chatgpt: { codex: login("plus"), c2: login("pro") } };

test("Google makes the image, the chat's own account first, and ChatGPT only when none can", async () => {
  const limit: Outcome = { kind: "limit", until: null };
  const { make, asked } = await setup({
    ...BOTH,
    answers: { google: [MADE, limit], g2: [MADE, limit] },
  });
  expect(await make()).toMatchObject({ account: "Google", kind: "google" });
  expect(await make({ [ACCOUNT_KEY]: "g2" })).toMatchObject({ account: "Google g2" });
  expect(await make({ [ACCOUNT_KEY]: "c2" })).toMatchObject({ account: "ChatGPT c2" });
  expect(asked).toEqual(["google", "g2", "google", "g2", "c2"]);
});

test("the user may put ChatGPT first", async () => {
  const { make, asked } = await setup({ ...BOTH, first: "codex" });
  await make({ [ACCOUNT_KEY]: "g2" });
  expect(asked).toEqual(["codex"]);
});

test("a refusal of the content is not tried elsewhere", async () => {
  const { make, asked } = await setup({
    ...BOTH,
    answers: { google: [{ kind: "refused", why: "content rules" }] },
  });
  expect(await make()).toEqual({
    problem: "The image model refused this description: content rules",
  });
  expect(asked).toEqual(["google"]);
});

test("a passing failure is asked again before the next account", async () => {
  const passing: Outcome = { kind: "passing", why: "busy" };
  const { make, asked, waits } = await setup({
    ...BOTH,
    answers: { google: [passing, passing, passing], g2: [passing] },
  });
  expect(await make()).toMatchObject({ account: "Google g2" });
  expect(asked).toEqual(["google", "google", "google", "g2", "g2"]);
  expect(waits).toEqual([2_000, 8_000, 2_000]);
});

test("an outage its CLI already waited out goes straight to the next account", async () => {
  const { make, asked } = await setup({
    ...BOTH,
    tryMs: 150_000,
    answers: { google: [{ kind: "passing", why: "network" }] },
  });
  expect(await make()).toMatchObject({ account: "Google g2" });
  expect(asked).toEqual(["google", "g2"]);
});

test("a limit is not asked again before it ends, and the agent hears when", async () => {
  const { make, asked } = await setup({
    google: ["google"],
    answers: { google: [{ kind: "limit", until: NOW + 3_600_000 }] },
  });
  for (let round = 0; round < 2; round++)
    expect(await make()).toMatchObject({
      problem: expect.stringMatching(/Google is at its limit.*back at \d{4}/),
    });
  expect(asked).toEqual(["google"]);
});

const image = (format: string) => ({ file: `a.${format}`, format });

test.each([
  ["a transparent background", { transparent: true }, "makes no transparent background"],
  ["four images", { start: Array(4).fill(image("png")) }, "starts from 3 images at most"],
  ["a GIF", { start: [image("gif")] }, "does not start from a GIF image"],
] as const)("%s goes to ChatGPT, or the agent hears why not", async (_name, request, why) => {
  const both = await setup(BOTH);
  expect(await both.make({}, request)).toMatchObject({ kind: "codex" });
  expect(both.asked).toEqual(["codex"]);
  const alone = await setup({ google: ["google"] });
  expect(await alone.make({}, request)).toMatchObject({ problem: expect.stringContaining(why) });
  expect(alone.asked).toEqual([]);
});

test.each([
  ["a free ChatGPT plan", { chatgpt: { codex: login("free") } }, false],
  ["an OpenAI key", { chatgpt: { codex: { OPENAI_API_KEY: "sk", tokens: null } } }, false],
  ["no ChatGPT login", { chatgpt: { codex: null } }, false],
  [
    "a ChatGPT login in the keyring",
    { chatgpt: { codex: null }, readings: { codex: { state: "ready", plan: "Plus" } } },
    true,
  ],
  ["a Google account", { google: ["google"] }, true],
  ["a signed-out agy", { google: ["google"], agySignedIn: false }, false],
  [
    "a Google account known to be signed out",
    { google: ["google"], readings: { google: { state: "signed_out" } } },
    false,
  ],
] satisfies [string, Setup, boolean][])("%s makes images: %s", async (_name, options, exists) => {
  const { makers } = await setup(options);
  expect(await makers.exist(paseo, {})).toBe(exists);
});

test("agy is not started at every chat to know whether it is signed in", async () => {
  const { makers, checks } = await setup({ google: ["google"], agySignedIn: false });
  for (let chat = 0; chat < 3; chat++) await makers.exist(paseo, {});
  expect(checks()).toBe(1);
});

test("an account kept for the user's own choice serves only its chats", async () => {
  const { makers } = await setup({ google: ["g2"], manualOnly: ["g2"] });
  expect(await makers.exist(paseo, {})).toBe(false);
  expect(await makers.exist(paseo, { [ACCOUNT_KEY]: "g2" })).toBe(true);
});
