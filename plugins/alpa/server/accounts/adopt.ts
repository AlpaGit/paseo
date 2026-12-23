import { stat } from "node:fs/promises";
import path from "node:path";
import type { AccountKind, SwitchingSettings } from "../../shared/accounts/contracts.js";
import { codexHome } from "./logins.js";
import { geminiHome } from "./gemini-home.js";
import { hasLogin } from "./homes.js";
import { onSameDisk } from "./linked-login.js";
import { userHome } from "./shared-home.js";
import type { Account, AccountStore } from "./store.js";

/** What a1pa's export says of its accounts: its docs/STORAGE.md §9. */
export interface A1paAccounts {
  connectors: readonly { id: string; kind: string; name?: string; home?: string }[];
  switch?: {
    enabled: boolean;
    short_line: number;
    week_line?: number | null;
    /** By connector, its own line for the 5 hours. */
    lines?: Readonly<Record<string, number>>;
    out?: readonly string[];
    strategy?: string;
  };
  /** The connector of its default model. */
  preferred?: string;
}

export interface Adoption {
  /** The account here of each connector there. */
  accounts: Record<string, string>;
  /** Connectors whose account comes signed out, `notes` saying why. */
  missing: string[];
  notes: {
    connector: string;
    name: string | null;
    state: "signed_out" | "folder_gone" | "not_shared";
  }[];
  /** Settings of its automatic switch that have no equal here. */
  left: "strategy"[];
}

const KINDS: Readonly<Record<string, AccountKind>> = {
  "anthropic-account": "claude",
  "chatgpt-account": "codex",
  "google-account": "google",
};

/**
 * Takes a1pa's accounts by reference: one login, in the folder where a1pa keeps it, so a token that
 * changes changes for both. None is used yet, see `AccountStore.open`. No login is read or copied. Safe to run again.
 */
export async function adoptFrom(
  store: AccountStore,
  { connectors, switch: rules, preferred }: A1paAccounts,
  env: NodeJS.ProcessEnv,
): Promise<Adoption> {
  const adoption: Adoption = { accounts: {}, missing: [], notes: [], left: [] };
  const taken: Account[] = [];
  const first: Record<string, string> = {};
  for (const connector of connectors) {
    const kind = KINDS[connector.kind];
    if (!kind || !connector.home) continue;
    const own = await place(store, { connector: connector.id, kind, home: connector.home }, env);
    const account = describe(connector, kind, own, rules);
    taken.push(account);
    adoption.accounts[connector.id] = account.id;
    if (own.note)
      adoption.notes.push({ connector: connector.id, name: account.name, state: own.note });
    const isFirst = !first[kind] && !account.manualOnly;
    if (connector.id === preferred || isFirst) first[kind] = account.id;
  }
  await store.adopt(taken, { settings: rules ? switchingOf(rules) : null, preferred: first });
  for (const account of taken) await noteLogin(store, account, adoption);
  if (rules?.enabled && rules.strategy && rules.strategy !== "most_room")
    adoption.left.push("strategy");
  adoption.missing = adoption.notes.map(({ connector }) => connector);
  return adoption;
}

function describe(
  { id, name }: A1paAccounts["connectors"][number],
  kind: AccountKind,
  own: Place,
  rules: A1paAccounts["switch"],
): Account {
  const line = rules?.lines?.[id];
  return {
    id: own.id,
    kind,
    name: name ?? null,
    manualOnly: rules?.out?.includes(id) ?? false,
    ...(line === undefined ? {} : { threshold: percent(line) }),
    ...own.where,
  };
}

function switchingOf(rules: NonNullable<A1paAccounts["switch"]>): SwitchingSettings {
  return {
    auto: rules.enabled,
    threshold: percent(rules.short_line),
    weekThreshold: rules.week_line == null ? null : percent(rules.week_line),
  };
}

const THEIR_ID = /^(?:claude|codex|google)-a1pa-/;

/**
 * What going back to a1pa forgets: its accounts, and those that came with no folder. A login that is
 * nowhere but here stays, and its account is the user's own by now: they signed in here, or a1pa's
 * folder went since.
 */
export async function listFromA1pa(store: AccountStore): Promise<Account[]> {
  const leaving: Account[] = [];
  for (const account of await store.all()) {
    const { id, kind, adopted } = account;
    if (!adopted && !THEIR_ID.test(id)) continue;
    const isTheirs = adopted !== undefined && (await exists(adopted.folder));
    // The file, not the last reading, which may be older than a sign-in: only a Keychain has none.
    const isInKeychain =
      !adopted && usesKeychain(kind) && (await store.reading(id))?.state === "ready";
    const isOnlyHere = !isTheirs && (isInKeychain || (await hasLogin(kind, store.folder(id))));
    if (!isOnlyHere) leaving.push(account);
    else if (adopted) await store.detach(id);
  }
  return leaving;
}

/** Shares of a window there, whole percents here, within what the setting takes. */
function percent(line: number): number {
  return Math.min(99, Math.max(50, Math.round(line * 100)));
}

interface Place {
  id: string;
  where: Pick<Account, "folder" | "adopted">;
  note?: Adoption["notes"][number]["state"];
}

async function place(
  store: AccountStore,
  { connector, kind, home }: { connector: string; kind: AccountKind; home: string },
  env: NodeJS.ProcessEnv,
): Promise<Place> {
  // One that follows the CLI's own login is, here, the account that does.
  const cli = { claude: claudeHome(env), codex: codexHome(env), google: null }[kind];
  if (cli && samePath(cli, home)) return { id: kind, where: {} };
  const id = `${kind}-a1pa-${connector.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  if (!(await exists(home))) return { id, where: {}, note: "folder_gone" };
  const adopted = { connector, folder: home, isOpen: false };
  if (kind !== "google") return { id, where: { adopted, folder: home } };
  const folder = await folderBeside(store, id, home, env);
  return folder ? { id, where: { adopted, folder } } : { id, where: {}, note: "not_shared" };
}

/** A folder of ours on the disk of a1pa's, where the login's file can have a second name. */
async function folderBeside(
  store: AccountStore,
  id: string,
  theirs: string,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  const local = env.LOCALAPPDATA || path.join(userHome(env), ".local", "share");
  const candidates = [store.ownFolder(id), path.join(local, "paseo-alpa", "accounts", id)];
  for (const candidate of [...candidates, path.join(geminiHome(env), "paseo-alpa", id)])
    if (await onSameDisk(candidate, theirs)) return candidate;
  return null;
}

/** On macOS Claude Code keeps a login in the Keychain, under its folder's name. */
function usesKeychain(kind: AccountKind): boolean {
  return kind === "claude" && process.platform === "darwin";
}

async function noteLogin(store: AccountStore, account: Account, { notes }: Adoption) {
  if (!account.adopted) return;
  const { connector, folder } = account.adopted;
  const { kind, id, name } = account;
  const isSignedIn = usesKeychain(kind) || (await hasLogin(kind, folder));
  if (!isSignedIn) notes.push({ connector, name, state: "signed_out" });
  // Until its usage is read: new chats may start on it.
  if (await store.reading(id)) return;
  const state = isSignedIn ? "ready" : "signed_out";
  await store.setReading(id, {
    key: null,
    email: null,
    plan: null,
    state,
    windows: [],
    readAt: null,
  });
}

function claudeHome(env: NodeJS.ProcessEnv): string {
  return env.CLAUDE_CONFIG_DIR || path.join(userHome(env), ".claude");
}

function samePath(one: string, two: string): boolean {
  const [first, second] = [path.resolve(one), path.resolve(two)];
  return process.platform === "win32"
    ? first.toLowerCase() === second.toLowerCase()
    : first === second;
}

function exists(file: string): Promise<boolean> {
  return stat(file).then(
    () => true,
    () => false,
  );
}
