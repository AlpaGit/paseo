import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import type { AccountKind } from "../../shared/accounts/contracts.js";
import { CODEX_SETUP } from "./codex-home.js";
import { GEMINI_GROWTH, GEMINI_SETUP, geminiHome, GOOGLE_TOKEN } from "./gemini-home.js";
import { followSignOut, joinLogins, shareLogin } from "./linked-login.js";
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
  const mine = path.join(store.folder(account.id), GOOGLE_TOKEN);
  await mkdir(path.dirname(mine), { recursive: true, mode: 0o700 });
  const theirs = path.join(account.adopted.folder, GOOGLE_TOKEN);
  try {
    if (!(await followSignOut(mine, theirs))) await joinLogins(mine, theirs);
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
  await shareLogin(
    path.join(store.folder(account.id), GOOGLE_TOKEN),
    path.join(account.adopted.folder, GOOGLE_TOKEN),
  );
}

/** Forgets the account and deletes what is ours of it: a1pa's folder, and its login, stay. */
export async function eraseAccount(store: AccountStore, account: Account): Promise<void> {
  const folder = store.folder(account.id);
  await store.remove(account.id);
  const own = store.ownFolder(account.id);
  if (folder !== account.adopted?.folder) await removeHome(SETUPS[account.kind], folder);
  if (folder !== own) await removeHome(SETUPS[account.kind], own);
}
