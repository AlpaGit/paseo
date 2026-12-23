import {
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { adoptFrom, listFromA1pa, type A1paAccounts } from "./adopt.js";
import { GOOGLE_TOKEN } from "./gemini-home.js";
import { followSignedInAccount } from "./google.js";
import {
  afterSignIn,
  eraseAccount,
  LoginNotReturnedError,
  ownLoginPlace,
  prepareAccount,
} from "./homes.js";
import { accountEnv, GEMINI_DIR_FALLBACK_ENV } from "./logins.js";
import { AccountStore } from "./store.js";

let root: string;
let env: NodeJS.ProcessEnv;
let store: AccountStore;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "alpa-adopt-"));
  const home = path.join(root, "home");
  env = { HOME: home, USERPROFILE: home, LOCALAPPDATA: path.join(home, "local") };
  store = new AccountStore(path.join(root, "paseo"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const theirs = (id: string, ...file: string[]) => path.join(root, "a1pa", id, ...file);
async function login(id: string, file: string) {
  await mkdir(path.dirname(theirs(id, file)), { recursive: true });
  await writeFile(theirs(id, file), `${id}'s login`);
}
const CONNECTORS = [
  { id: "claude-2", kind: "anthropic-account", name: "Boulot" },
  { id: "claude", kind: "anthropic-account", name: "Perso" },
  { id: "chatgpt", kind: "chatgpt-account", name: "Perso" },
  { id: "google-2", kind: "google-account", name: "Asso" },
  { id: "key", kind: "anthropic-api", name: "Clé" },
];
async function a1pa(more: Partial<A1paAccounts> = {}): Promise<A1paAccounts> {
  await login("claude-2", ".credentials.json");
  await login("claude", ".credentials.json");
  await login("chatgpt", "auth.json");
  await login("google-2", GOOGLE_TOKEN);
  const connectors = CONNECTORS.map(({ id, kind, name }) => ({ id, kind, name, home: theirs(id) }));
  return { connectors, ...more };
}
/** a1pa has let go too. */
async function adopt(source: A1paAccounts) {
  const adoption = await adoptFrom(store, source, env);
  const settings = await store.settingsToOpen();
  await store.open();
  return { ...adoption, settings };
}
async function prepare(id: string) {
  const account = (await store.find(id))!;
  await prepareAccount(store, account, { env, codexHome: async () => path.join(root, "codex") });
  return account;
}

test("a1pa's accounts come with their names, in their order, on the login a1pa keeps", async () => {
  const { accounts, notes } = await adopt(await a1pa({ preferred: "claude" }));
  const claude = await store.accounts("claude");
  expect(claude.map(({ name }) => name)).toEqual(["Boulot", "Perso", null]);
  expect(notes).toEqual([]);
  expect(accounts.key).toBeUndefined();
  const perso = claude[1]!;
  expect(accounts["claude"]!).toBe(perso.id);
  expect(accountEnv(perso, store.folder(perso.id)).CLAUDE_SECURESTORAGE_CONFIG_DIR).toBe(
    theirs("claude"),
  );
  // New chats start where a1pa's did.
  expect((await store.fallback("claude"))?.id).toBe(perso.id);
  const codex = await prepare(accounts["chatgpt"]!);
  expect(accountEnv(codex, store.folder(codex.id)).CODEX_HOME).toBe(theirs("chatgpt"));
});

test("its automatic switch comes too, with each account's own threshold and those left out", async () => {
  const rules = {
    enabled: true,
    short_line: 0.85,
    week_line: 0.999,
    lines: { claude: 0.7 },
    out: ["claude-2"],
    strategy: "week_first",
  };
  const { settings, left } = await adopt(await a1pa({ switch: rules }));
  expect(settings).toEqual({ auto: true, threshold: 85, weekThreshold: 99 });
  expect(left).toEqual(["strategy"]);
  const [boulot, perso] = await store.accounts("claude");
  expect(boulot).toMatchObject({ manualOnly: true });
  expect(perso).toMatchObject({ manualOnly: false, threshold: 70 });
});

test("a second run changes nothing, and keeps what the user changed here", async () => {
  const source = await a1pa();
  const { accounts } = await adopt(source);
  const id = accounts["claude"]!;
  await store.update(id, { name: "Maison", preferred: true });
  const before = await store.accounts();
  await adopt(source);
  expect(await store.accounts()).toEqual(before);
  expect(await store.preferred("claude")).toBe(id);
});

test("one Google login under two names, its sessions apart from a1pa's", async () => {
  const { accounts } = await adopt(await a1pa());
  const id = accounts["google-2"]!;
  await prepare(id);
  const mine = path.join(store.folder(id), GOOGLE_TOKEN);
  expect(store.folder(id)).not.toBe(theirs("google-2"));
  expect(await readdir(theirs("google-2", "antigravity-cli"))).toEqual(["antigravity-oauth-token"]);

  // Written in place by either, both have it.
  await writeFile(theirs("google-2", GOOGLE_TOKEN), "refreshed by a1pa");
  expect(await readFile(mine, "utf8")).toBe("refreshed by a1pa");
  // Written anew under its name, the other has it from the next launch.
  await writeFile(`${mine}.new`, "refreshed here");
  await rename(`${mine}.new`, mine);
  await prepare(id);
  expect(await readFile(theirs("google-2", GOOGLE_TOKEN), "utf8")).toBe("refreshed here");
});

test("an account that has to stay on the login's disk lets nothing grow there", async () => {
  await a1pa();
  const [id, folder] = ["google-far", path.join(root, "far")];
  const adopted = { connector: "google-2", folder: theirs("google-2"), isOpen: true };
  const far = { id, kind: "google", name: null, manualOnly: false, folder, adopted } as const;
  await store.adopt([far], { settings: null, preferred: {} });
  const account = await prepare(id);
  await writeFile(path.join(folder, "antigravity-cli", "log", "acp.log"), "started");
  const app = path.join(store.ownFolder(id), "antigravity-cli");
  expect(await readFile(path.join(app, "log", "acp.log"), "utf8")).toBe("started");
  await eraseAccount(store, account);
  await expect(readdir(folder)).rejects.toThrow("ENOENT");
  await expect(readdir(app)).rejects.toThrow("ENOENT");
  expect(await readFile(theirs("google-2", GOOGLE_TOKEN), "utf8")).toBe("google-2's login");
});

test("the models are read on an account of a1pa's with its login in place", async () => {
  const { accounts } = await adopt(await a1pa());
  await followSignedInAccount(store, env);
  const folder = env[GEMINI_DIR_FALLBACK_ENV]!;
  expect(folder).toBe(store.folder(accounts["google-2"]!));
  expect(await readFile(path.join(folder, GOOGLE_TOKEN), "utf8")).toBe("google-2's login");
});

test("signed out in a1pa is signed out here, until the user signs in here", async () => {
  const { accounts } = await adopt(await a1pa());
  const id = accounts["google-2"]!;
  await prepare(id);
  await rm(theirs("google-2", GOOGLE_TOKEN));
  const account = await prepare(id);
  expect(await readdir(theirs("google-2", "antigravity-cli"))).toEqual([]);
  const mine = path.join(store.folder(id), GOOGLE_TOKEN);
  await expect(readFile(mine)).rejects.toThrow("ENOENT");
  await writeFile(mine, "signed in here");
  await afterSignIn(store, account);
  expect(await readFile(theirs("google-2", GOOGLE_TOKEN), "utf8")).toBe("signed in here");
});

test("an account with no login, or no folder left, comes signed out and is said", async () => {
  const source = await a1pa();
  await rm(theirs("claude", ".credentials.json"));
  await rm(theirs("chatgpt"), { recursive: true });
  const { accounts, notes } = await adopt(source);
  expect(notes).toEqual([
    { connector: "chatgpt", name: "Perso", state: "folder_gone" },
    { connector: "claude", name: "Perso", state: "signed_out" },
  ]);
  // The user signs in to a folder of ours, and going back then leaves them that account.
  const codex = accounts["chatgpt"]!;
  expect(store.folder(codex)).toBe(store.ownFolder(codex));
  expect((await listFromA1pa(store)).map(({ id }) => id)).toContain(codex);
  await mkdir(store.folder(codex), { recursive: true });
  await writeFile(path.join(store.folder(codex), "auth.json"), "signed in here");
  expect((await listFromA1pa(store)).map(({ id }) => id)).not.toContain(codex);
});

test("a folder that goes later is not made again in a1pa, and a new login is ours", async () => {
  const { accounts } = await adopt(await a1pa());
  const id = accounts["chatgpt"]!;
  await rm(path.join(root, "a1pa"), { recursive: true });
  const account = await prepare(id);
  expect(await readdir(root)).not.toContain("a1pa");
  expect((await ownLoginPlace(store, account)).adopted).toBeUndefined();
  expect(store.folder(id)).toBe(store.ownFolder(id));
});

test("removing an adopted account leaves a1pa's folder and login whole", async () => {
  const { accounts } = await adopt(await a1pa());
  for (const id of Object.values(accounts)) {
    const account = await prepare(id);
    const folder = store.folder(id);
    await eraseAccount(store, account);
    if (account.kind === "google") await expect(readdir(folder)).rejects.toThrow("ENOENT");
  }
  expect(await readFile(theirs("claude", ".credentials.json"), "utf8")).toBe("claude's login");
  expect(await readFile(theirs("chatgpt", "auth.json"), "utf8")).toBe("chatgpt's login");
  expect(await readFile(theirs("google-2", GOOGLE_TOKEN), "utf8")).toBe("google-2's login");
  expect((await store.accounts()).map(({ id }) => id).sort()).toEqual([
    "claude",
    "codex",
    "google",
  ]);
  // Taken again after going back and forth: the same accounts, which their chats still name.
  expect((await adopt(await a1pa())).accounts).toEqual(accounts);
});

test("an account that follows the CLI's own login is this computer's one here", async () => {
  const own = path.join(root, "home", ".claude");
  const connectors = [{ id: "claude", kind: "anthropic-account", name: "Perso", home: own }];
  const { accounts } = await adopt({ connectors });
  expect(accounts["claude"]!).toBe("claude");
  expect((await store.find("claude"))?.name).toBe("Perso");
});

test("a login that already has two names is left as it is", async () => {
  await login("google-2", GOOGLE_TOKEN);
  const other = path.join(root, "other");
  await link(theirs("google-2", GOOGLE_TOKEN), other);
  const { joinLogins } = await import("./linked-login.js");
  expect(await joinLogins(other, theirs("google-2", GOOGLE_TOKEN))).toBe(true);
  expect(await readdir(root)).not.toContain(`other.${process.pid}.link`);
});

test("while a1pa runs, nothing here uses or shows its accounts", async () => {
  const before = await store.accounts();
  const source = await a1pa({ preferred: "claude", switch: { enabled: true, short_line: 0.8 } });
  const { accounts } = await adoptFrom(store, source, env);
  expect(await store.accounts()).toEqual(before);
  expect((await store.fallback("claude"))?.id).toBe("claude");
  // A chat that names one keeps its name.
  expect(await store.find(accounts.claude)).not.toBeNull();

  expect(await store.settingsToOpen()).toMatchObject({ auto: true, threshold: 80 });
  await store.open();
  expect((await store.fallback("claude"))?.id).toBe(accounts.claude);
  // Later steps of the same move change nothing of that.
  await adoptFrom(store, source, env);
  expect((await store.fallback("claude"))?.id).toBe(accounts.claude);
  expect(await store.settingsToOpen()).toBeNull();
});

/** agy's way to renew a login: a new file, put in the place of the old one. */
async function writeAnew(file: string, text: string) {
  await writeFile(`${file}.new`, text);
  await rename(`${file}.new`, file);
}

test("a Google login renewed on either side is a1pa's once the account goes", async () => {
  const { accounts } = await adopt(await a1pa());
  const id = accounts["google-2"]!;
  const account = await prepare(id);
  const [mine, his] = [path.join(store.folder(id), GOOGLE_TOKEN), theirs("google-2", GOOGLE_TOKEN)];
  await writeAnew(his, "renewed there");
  await utimes(his, 1, 1);
  await writeAnew(mine, "renewed here");
  await eraseAccount(store, account);
  expect(await readFile(his, "utf8")).toBe("renewed here");

  await adopt(await a1pa());
  const again = await prepare(id);
  await writeAnew(his, "renewed there");
  await utimes(mine, 1, 1);
  await eraseAccount(store, again);
  expect(await readFile(his, "utf8")).toBe("renewed there");
});

test("an account whose login a1pa cannot be given is not erased", async () => {
  const { accounts } = await adopt(await a1pa());
  const id = accounts["google-2"]!;
  const account = await prepare(id);
  const mine = path.join(store.folder(id), GOOGLE_TOKEN);
  await writeAnew(mine, "renewed here");
  // Nothing can be put in the place of a folder.
  await rm(theirs("google-2", GOOGLE_TOKEN));
  await mkdir(theirs("google-2", GOOGLE_TOKEN, "held"), { recursive: true });
  await utimes(theirs("google-2", GOOGLE_TOKEN), 1, 1);
  await expect(eraseAccount(store, account)).rejects.toThrow(LoginNotReturnedError);
  expect(await readFile(mine, "utf8")).toBe("renewed here");
  expect(await store.find(id)).not.toBeNull();
});

test("a sign-in a1pa was never given is not taken for a sign-out there", async () => {
  const source = await a1pa();
  await rm(theirs("google-2", GOOGLE_TOKEN));
  const { accounts } = await adopt(source);
  const id = accounts["google-2"]!;
  await prepare(id);
  await writeFile(path.join(store.folder(id), GOOGLE_TOKEN), "signed in here");
  await eraseAccount(store, await prepare(id));
  expect(await readFile(theirs("google-2", GOOGLE_TOKEN), "utf8")).toBe("signed in here");
});

test("going back leaves here a login that is nowhere else", async () => {
  const source = await a1pa();
  await rm(theirs("claude"), { recursive: true });
  const { accounts } = await adopt(source);
  // Signed in to our folder, its usage not read yet.
  await mkdir(store.folder(accounts.claude!), { recursive: true });
  await writeFile(path.join(store.folder(accounts.claude!), ".credentials.json"), "{}");
  // And one whose folder in a1pa went since.
  const google = accounts["google-2"]!;
  await prepare(google);
  await rm(theirs("google-2"), { recursive: true });
  const leaving = (await listFromA1pa(store)).map(({ id }) => id);
  expect(leaving).not.toContain(accounts.claude);
  expect(leaving).not.toContain(google);
  expect(leaving).toContain(accounts["claude-2"]);
  expect((await store.find(google))?.adopted).toBeUndefined();
  expect(await readFile(path.join(store.folder(google), GOOGLE_TOKEN), "utf8")).toBe(
    "google-2's login",
  );
});
