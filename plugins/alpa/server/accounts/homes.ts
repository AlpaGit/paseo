import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import type { AccountKind } from "../../shared/accounts/contracts.js";
import { CODEX_SETUP } from "./codex-home.js";
import { GEMINI_GROWTH, GEMINI_SETUP, geminiHome, GOOGLE_TOKEN } from "./gemini-home.js";
import { followSignOut, joinLogins, sharedFile, shareLogin } from "./linked-login.js";
import { prepareHome, removeHome, type SharedSetup } from "./shared-home.js";
import { isDefaultAccount, type Account, type AccountStore } from "./store.js";

const SETUPS: Record<AccountKind, SharedSetup> = {
  claude: { stores: [], files: [], folders: [], logins: [".credentials.json"] },
  codex: CODEX_SETUP,
  google: GEMINI_SETUP,
};

const isFolder = (folder: string) =>
  stat(folder).then(
    (found) => found.isDirectory(),
    () => false,
  );

/** Makes ready the folder an account's CLI runs with. `codexHome`: the user's own. */
export async function prepareAccount(
  store: AccountStore,
  account: Account,
  { env, codexHome }: { env: NodeJS.ProcessEnv; codexHome: () => Promise<string> },
): Promise<void> {
  if (isDefaultAccount(account)) return;
  const folder = store.folder(account.id);
  // a1pa's folder is used as a1pa does, never made again: gone, the account is signed out.
  const isTheirs = account.adopted?.folder === folder;
  if (isTheirs && !(await isFolder(folder))) return;
  if (account.kind === "codex") await prepareHome(CODEX_SETUP, await codexHome(), folder);
  if (account.kind === "google") {
    await prepareHome(GEMINI_SETUP, geminiHome(env), folder);
    // On another disk than Paseo's home for the login's sake: only that and small files stay there.
    const own = store.ownFolder(account.id);
    if (folder !== own) await prepareHome(GEMINI_GROWTH, own, folder);
    await joinGoogleLogin(store, account);
  }
}

/**
 * agy keeps the login beside its sessions, and a1pa erases from its own folder the sessions none
 * of its chats names. So the account has a folder of ours, and shares the login's file alone.
 */
export async function joinGoogleLogin(store: AccountStore, account: Account): Promise<void> {
  if (account.kind !== "google" || !account.adopted) return;
  const { mine, theirs } = loginPlaces(store, account.id, account.adopted);
  await mkdir(path.dirname(mine), { recursive: true, mode: 0o700 });
  try {
    // Read again: a chat may hold the account as it was before the last join.
    const shared = (await store.find(account.id))?.adopted?.shared;
    if (!(await followSignOut(mine, theirs, shared))) await joinLogins(mine, theirs);
    await noteShared(store, account.id, { mine, theirs });
  } catch (error) {
    // Held by the other app for a moment: ours still works, and the next launch joins them.
    console.warn(`[accounts] could not join the login of ${account.id} with a1pa's`, error);
  }
}

/** Before a sign-in: one whose folder in a1pa is gone gets a folder of ours. */
export async function ownLoginPlace(store: AccountStore, account: Account): Promise<Account> {
  if (!account.adopted || (await isFolder(account.adopted.folder))) return account;
  await store.detach(account.id);
  return (await store.find(account.id)) ?? account;
}

export async function afterSignIn(store: AccountStore, account: Account): Promise<void> {
  if (account.kind !== "google" || !account.adopted) return;
  const places = loginPlaces(store, account.id, account.adopted);
  await shareLogin(places.mine, places.theirs);
  await noteShared(store, account.id, places);
}

interface LoginPlaces {
  mine: string;
  theirs: string;
}

function loginPlaces(
  store: AccountStore,
  id: string,
  { folder }: NonNullable<Account["adopted"]>,
): LoginPlaces {
  return {
    mine: path.join(store.folder(id), GOOGLE_TOKEN),
    theirs: path.join(folder, GOOGLE_TOKEN),
  };
}

async function noteShared(store: AccountStore, id: string, { mine, theirs }: LoginPlaces) {
  const shared = await sharedFile(mine, theirs);
  if (shared) await store.noteShared(id, shared);
}

/** Whether an account's login is in a file of `folder`. */
export function hasLogin(kind: AccountKind, folder: string): Promise<boolean> {
  return stat(path.join(folder, ...SETUPS[kind].logins)).then(
    (found) => found.isFile(),
    () => false,
  );
}

/** The latest login of an account could not be put in a1pa's folder: the account stays here. */
export class LoginNotReturnedError extends Error {
  constructor(account: Account, cause?: unknown) {
    super(`The login of ${account.name ?? account.id} could not be given back to a1pa`, { cause });
    this.name = "LoginNotReturnedError";
  }
}

/**
 * Before our folder of a Google account goes: agy may have written the login anew since the last
 * launch, on either side, and the latest has to be a1pa's. The other kinds have it there already.
 * No CLI may run on the account any more. A folder a1pa no longer has takes nothing.
 */
async function returnLogin(store: AccountStore, account: Account): Promise<void> {
  if (account.kind !== "google" || !account.adopted) return;
  if (!(await isFolder(account.adopted.folder))) return;
  const { mine, theirs } = loginPlaces(store, account.id, account.adopted);
  try {
    if (await followSignOut(mine, theirs, account.adopted.shared)) return;
    if (!(await hasLogin("google", store.folder(account.id)))) return;
    await mkdir(path.dirname(theirs), { recursive: true });
    if (await hasLogin("google", account.adopted.folder)) await joinLogins(mine, theirs);
    else await shareLogin(mine, theirs);
  } catch (error) {
    throw new LoginNotReturnedError(account, error);
  }
  if ((await sharedFile(mine, theirs)) === null) throw new LoginNotReturnedError(account);
}

/**
 * Forgets the account and deletes what is ours of it: a1pa's folder, and its login, stay. Throws a
 * `LoginNotReturnedError`, with nothing deleted, when a1pa would be left with an older login.
 */
export async function eraseAccount(store: AccountStore, known: Account): Promise<void> {
  const account = (await store.find(known.id)) ?? known;
  await returnLogin(store, account);
  const folder = store.folder(account.id);
  await store.remove(account.id);
  const own = store.ownFolder(account.id);
  if (folder !== account.adopted?.folder) await removeHome(SETUPS[account.kind], folder);
  // Of the other kinds, one is there only if the user signed in while a1pa's was gone: it stays.
  if (folder !== own && account.kind === "google") await removeHome(SETUPS.google, own);
}
