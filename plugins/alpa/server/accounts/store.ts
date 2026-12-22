import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  accountKindSchema,
  accountStateSchema,
  usageWindowSchema,
  type AccountKind,
  type AccountState,
} from "../../shared/accounts/contracts.js";
import { fallbackAccount, scopeBinds } from "../../shared/accounts/names.js";

const accountSchema = z.object({
  id: z.string(),
  kind: accountKindSchema,
  name: z.string().nullable(),
  manualOnly: z.boolean(),
});
export type Account = z.infer<typeof accountSchema>;

export const readingSchema = z.object({
  /** The subscription behind the login, so one signed in twice is seen as one. */
  key: z.string().nullable(),
  email: z.string().nullable(),
  plan: z.string().nullable(),
  state: accountStateSchema,
  windows: z.array(usageWindowSchema),
  readAt: z.number().nullable(),
});
export type Reading = z.infer<typeof readingSchema>;

const waitSchema = z.object({
  until: z.number(),
  accountId: z.string(),
  attempts: z.number(),
  /** What the chat is told when the wait ends. */
  text: z.string().default(""),
  /** Set just before the first try and sent again as it is, so Paseo takes the message once. */
  messageId: z.string().nullable().default(null),
});
export type Wait = z.infer<typeof waitSchema>;

const fileSchema = z.object({
  version: z.literal(1),
  accounts: z.array(accountSchema),
  readings: z.record(z.string(), readingSchema),
  /** By account id, or `id#scope` for a limit that binds only some models. */
  limits: z.record(z.string(), z.number()),
  /** Chats stopped by a limit with no free account, by agent id. */
  waits: z.record(z.string(), waitSchema),
  /** Ids of removed accounts. Their chats still name them, so no later account takes one. */
  removed: z.array(z.string()).default([]),
});
type StoreFile = z.infer<typeof fileSchema>;

const DEFAULTS: readonly Account[] = [
  { id: "claude", kind: "claude", name: null, manualOnly: false },
  { id: "codex", kind: "codex", name: null, manualOnly: false },
  { id: "google", kind: "google", name: null, manualOnly: false },
];

export function isDefaultAccount(account: Pick<Account, "id" | "kind">): boolean {
  return account.id === account.kind;
}

function scopeOf(limitKey: string): string {
  return limitKey.slice(limitKey.indexOf("#") + 1);
}

export function resolveHome(env: NodeJS.ProcessEnv): string {
  const raw = env.PASEO_HOME ?? "~/.paseo";
  return path.resolve(
    raw === "~" || raw.startsWith("~/") ? path.join(homedir(), raw.slice(1)) : raw,
  );
}

function slug(name: string): string {
  return name
    .normalize("NFD")
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30);
}

/**
 * The accounts and what was last read of them, in one small file under the Paseo home. The two CLI
 * logins are always there; the file keeps only what the user changed about them.
 */
export class AccountStore {
  private data: StoreFile | null = null;
  private loading: Promise<StoreFile> | null = null;
  private writing: Promise<void> = Promise.resolve();
  private readonly directory: string;

  constructor(home: string) {
    this.directory = path.join(home, "alpa");
  }

  folder(accountId: string): string {
    return path.join(this.directory, "accounts", accountId);
  }

  async accounts(kind?: AccountKind): Promise<Account[]> {
    const { accounts } = await this.load();
    return kind ? accounts.filter((account) => account.kind === kind) : accounts;
  }

  async find(id: string | null | undefined): Promise<Account | null> {
    return (await this.accounts()).find((account) => account.id === id) ?? null;
  }

  async add(kind: AccountKind, name: string): Promise<Account> {
    const base = `${kind}-${slug(name) || "account"}`;
    const account: Account = { id: base, kind, name, manualOnly: false };
    // The id is chosen and taken in one step: two accounts added together never share a folder.
    await this.change(({ accounts, removed }) => {
      const taken = new Set([...accounts.map(({ id }) => id), ...removed]);
      for (let suffix = 2; taken.has(account.id); suffix++) account.id = `${base}-${suffix}`;
      accounts.push(account);
    });
    await mkdir(this.folder(account.id), { recursive: true, mode: 0o700 });
    return account;
  }

  async update(id: string, patch: Partial<Pick<Account, "name" | "manualOnly">>): Promise<void> {
    await this.change((data) => {
      const account = data.accounts.find((candidate) => candidate.id === id);
      if (account) Object.assign(account, patch);
    });
  }

  async remove(id: string): Promise<void> {
    await this.change((data) => {
      data.accounts = data.accounts.filter((account) => account.id !== id);
      data.removed.push(id);
      delete data.readings[id];
      for (const key of Object.keys(data.limits))
        if (key === id || key.startsWith(`${id}#`)) delete data.limits[key];
    });
  }

  async reading(id: string): Promise<Reading | null> {
    return (await this.load()).readings[id] ?? null;
  }

  /** The accounts of a kind with what was last known of their login. */
  async standings(kind: AccountKind): Promise<(Account & { state: AccountState })[]> {
    const { accounts, readings } = await this.load();
    return accounts
      .filter((account) => account.kind === kind)
      .map(({ id, name, manualOnly }) => ({
        id,
        kind,
        name,
        manualOnly,
        state: readings[id]?.state ?? "unknown",
      }));
  }

  /** The account of a chat that names none, see `fallbackAccount`. Never one in `leaving`. */
  async fallback(kind: AccountKind, leaving?: ReadonlySet<string>): Promise<Account | null> {
    const standings = (await this.standings(kind)).filter(({ id }) => !leaving?.has(id));
    return this.find(fallbackAccount(standings, kind)?.id);
  }

  async setReading(id: string, reading: Reading): Promise<void> {
    const { readings } = await this.load();
    if (JSON.stringify(readings[id]) === JSON.stringify(reading)) return;
    await this.change((data) => {
      data.readings[id] = reading;
    });
  }

  /** Until when `model` cannot run on the account, or null. */
  async limitedUntil(id: string, model: string | null): Promise<number | null> {
    const { limits } = await this.load();
    const binding = Object.entries(limits)
      .filter(
        ([key]) => key === id || (key.startsWith(`${id}#`) && scopeBinds(scopeOf(key), model)),
      )
      .map(([, until]) => until);
    return binding.length > 0 ? Math.max(...binding) : null;
  }

  async setLimit(id: string, scope: string | null, until: number): Promise<void> {
    await this.change((data) => {
      data.limits[scope === null ? id : `${id}#${scope}`] = until;
    });
  }

  /** The account just answered on `model`. */
  async clearLimits(id: string, model: string | null): Promise<void> {
    if ((await this.limitedUntil(id, model)) === null) return;
    await this.change((data) => {
      for (const key of Object.keys(data.limits))
        if (key === id || (key.startsWith(`${id}#`) && scopeBinds(scopeOf(key), model)))
          delete data.limits[key];
    });
  }

  async waits(): Promise<Readonly<Record<string, Wait>>> {
    return (await this.load()).waits;
  }

  async setWait(agentId: string, wait: Wait | null): Promise<void> {
    const { waits } = await this.load();
    if (!wait && !waits[agentId]) return;
    await this.change((data) => {
      if (wait) data.waits[agentId] = wait;
      else delete data.waits[agentId];
    });
  }

  private load(): Promise<StoreFile> {
    if (this.data) return Promise.resolve(this.data);
    this.loading ??= this.read().then((data) => {
      this.data = data;
      return data;
    });
    return this.loading;
  }

  private async read(): Promise<StoreFile> {
    let text: string;
    try {
      text = await readFile(this.file(), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return {
        version: 1,
        accounts: structuredClone([...DEFAULTS]),
        readings: {},
        limits: {},
        waits: {},
        removed: [],
      };
    }
    const data = fileSchema.parse(JSON.parse(text));
    // A kind of account added since the file was written.
    for (const own of DEFAULTS)
      if (!data.accounts.some((account) => account.id === own.id)) data.accounts.push({ ...own });
    return data;
  }

  private file(): string {
    return path.join(this.directory, "accounts.json");
  }

  /** Changes memory at once; writes run one at a time, and those that pile up become one. */
  private async change(apply: (data: StoreFile) => void): Promise<void> {
    const data = await this.load();
    apply(data);
    this.pending ??= this.writing.then(() => {
      this.pending = null;
      return this.write(JSON.stringify(data, null, 2));
    });
    this.writing = this.pending.catch(() => undefined);
    await this.pending;
  }
  private pending: Promise<void> | null = null;

  private async write(text: string): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const temporary = `${this.file()}.${process.pid}.tmp`;
    await writeFile(temporary, text, { mode: 0o600 });
    await rename(temporary, this.file());
  }
}

let shared: AccountStore | null = null;

/** The plugin's one store: a second instance would write over the first one's file. */
export function accountStore(): AccountStore {
  shared ??= new AccountStore(resolveHome(process.env));
  return shared;
}
