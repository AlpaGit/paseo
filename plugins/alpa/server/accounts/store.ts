import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  accountKindSchema,
  accountStateSchema,
  failureCauseSchema,
  switchingSettings,
  switchRowSchema,
  usageWindowSchema,
  type AccountKind,
  type AccountState,
  type SwitchingSettings,
} from "../../shared/accounts/contracts.js";
import { fallbackAccount, scopeBinds } from "../../shared/accounts/names.js";
import { writeWhole } from "../write-file.js";
import { AccountUses } from "./uses.js";

const accountSchema = z.object({
  id: z.string(),
  kind: accountKindSchema,
  name: z.string().nullable(),
  manualOnly: z.boolean(),
  /** Percent of the 5-hour window it is left at, in place of the setting for all accounts. */
  threshold: z.number().optional(),
  /** Where its login is, when that is not in a folder of ours. */
  folder: z.string().optional(),
  /** An account of a1pa's, used where a1pa keeps it: `folder` there is never ours to delete. */
  adopted: z
    .object({
      connector: z.string(),
      folder: z.string(),
      /** False while a1pa runs: it alone uses the login. */
      isOpen: z.boolean(),
      /** Google's: the file both had for their login when it was last seen, see `sharedFile`. */
      shared: z.string().optional(),
    })
    .optional(),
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
  /** What failed, for a turn that is asked again; null for one a limit stopped. */
  cause: failureCauseSchema.nullable().default(null),
  /** Tries since the last turn that got somewhere. */
  tries: z.number().default(0),
  /** The line in the chat that says it waits. */
  row: z.object({ id: z.string(), data: switchRowSchema }).nullable().default(null),
  /** A turn of a1pa's, by its key: what follows it is told when it is taken. */
  handed: z.string().nullable().default(null),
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
  /** By kind, the account of new chats, when it is not the CLI's own login. */
  preferred: z.record(z.string(), z.string()).default({}),
  /** Turns of a1pa's taken in charge, by their keys: once each. */
  handedOver: z.array(z.string()).default([]),
  /** a1pa's automatic switch and preferred accounts, until its accounts open. */
  toOpen: z
    .object({
      settings: switchingSettings.schema.nullable(),
      preferred: z.record(z.string(), z.string()),
    })
    .nullable()
    .default(null),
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

/** Whether it may be used here: not while a1pa, whose login it is, runs. */
export function isOpen({ adopted }: Account): boolean {
  return adopted?.isOpen !== false;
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
  /** Who runs a CLI on an account besides its chats. */
  readonly uses = new AccountUses();

  constructor(home: string) {
    this.directory = path.join(home, "alpa");
  }

  folder(accountId: string): string {
    const known = this.data?.accounts.find(({ id }) => id === accountId)?.folder;
    return known ?? this.ownFolder(accountId);
  }

  ownFolder(accountId: string): string {
    return path.join(this.directory, "accounts", accountId);
  }

  async accounts(kind?: AccountKind): Promise<Account[]> {
    const { accounts } = await this.load();
    return accounts.filter((account) => isOpen(account) && (!kind || account.kind === kind));
  }

  /** One that a1pa still uses is found too, so that a chat goes on naming it. */
  async find(id: string | null | undefined): Promise<Account | null> {
    return (await this.load()).accounts.find((account) => account.id === id) ?? null;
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

  async update(
    id: string,
    { preferred, ...patch }: Partial<Omit<Account, "id" | "kind">> & { preferred?: true },
  ): Promise<void> {
    await this.change((data) => {
      const account = data.accounts.find((candidate) => candidate.id === id);
      if (!account) return;
      Object.assign(account, patch);
      if (preferred) data.preferred[account.kind] = id;
    });
  }

  /**
   * Takes accounts in, before the ones of their kind, in their order. Known ones are updated, and
   * stay open if they are. The rest waits for `open`.
   */
  async adopt(
    accounts: readonly Account[],
    toOpen: NonNullable<StoreFile["toOpen"]>,
  ): Promise<void> {
    await this.change((data) => {
      const isFirst = !data.accounts.some(({ adopted }) => adopted?.isOpen);
      const others = data.accounts.filter(({ id }) => !accounts.some((taken) => taken.id === id));
      const taken = accounts.map((account) => {
        const known = data.accounts.find(({ id }) => id === account.id);
        if (!known) return account;
        if (account.adopted && known.adopted) {
          account.adopted.isOpen = known.adopted.isOpen;
          account.adopted.shared = known.adopted.shared;
        }
        // What the user changed here since stays.
        account.name = known.name ?? account.name;
        account.manualOnly ||= known.manualOnly;
        account.threshold = known.threshold ?? account.threshold;
        return account;
      });
      data.accounts = [...taken, ...others];
      data.removed = data.removed.filter((id) => !accounts.some((account) => account.id === id));
      if (!taken.some((account) => !isOpen(account))) return;
      // The user may have changed them here since the first ones came.
      data.toOpen = isFirst ? toOpen : { ...toOpen, settings: null };
    });
  }

  /** The settings a1pa had for its automatic switch, until `open`. */
  async settingsToOpen(): Promise<SwitchingSettings | null> {
    return (await this.load()).toOpen?.settings ?? null;
  }

  /** a1pa has let go. */
  async open(): Promise<void> {
    await this.change((data) => {
      for (const { adopted } of data.accounts) if (adopted) adopted.isOpen = true;
      if (!data.toOpen) return;
      data.preferred = { ...data.toOpen.preferred, ...data.preferred };
      data.toOpen = null;
    });
  }

  /** Those a1pa still uses too. */
  async all(): Promise<Account[]> {
    return (await this.load()).accounts;
  }

  async noteShared(id: string, shared: string): Promise<void> {
    const adopted = (await this.find(id))?.adopted;
    if (!adopted || adopted.shared === shared) return;
    await this.change((data) => {
      const account = data.accounts.find((candidate) => candidate.id === id);
      if (account?.adopted) account.adopted.shared = shared;
    });
  }

  /** Its folder in a1pa is gone: from now on the account is ours alone. */
  async detach(id: string): Promise<void> {
    await this.change((data) => {
      const account = data.accounts.find((candidate) => candidate.id === id);
      if (!account?.adopted) return;
      if (account.folder === account.adopted.folder) delete account.folder;
      delete account.adopted;
    });
  }

  async remove(id: string): Promise<void> {
    await this.change((data) => {
      data.accounts = data.accounts.filter((account) => account.id !== id);
      data.removed.push(id);
      if (!data.accounts.some(({ adopted }) => adopted)) data.toOpen = null;
      for (const [kind, preferred] of Object.entries(data.preferred))
        if (preferred === id) delete data.preferred[kind];
      delete data.readings[id];
      for (const key of Object.keys(data.limits))
        if (key === id || key.startsWith(`${id}#`)) delete data.limits[key];
    });
  }

  async reading(id: string): Promise<Reading | null> {
    return (await this.load()).readings[id] ?? null;
  }

  /** The accounts of a kind with what was last known of their login. */
  async standings(kind: AccountKind): Promise<
    (Pick<Account, "id" | "kind" | "name" | "manualOnly"> & {
      state: AccountState;
      isPreferred: boolean;
    })[]
  > {
    const { accounts, readings, preferred } = await this.load();
    return accounts
      .filter((account) => account.kind === kind && isOpen(account))
      .map(({ id, name, manualOnly }) => ({
        id,
        kind,
        name,
        manualOnly,
        state: readings[id]?.state ?? "unknown",
        isPreferred: (preferred[kind] ?? kind) === id,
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
    this.onWaitChange?.(agentId);
  }
  onWaitChange: ((agentId: string) => void) | null = null;

  /** The account of new chats of a kind: the CLI's own login until the user, or a1pa, says other. */
  async preferred(kind: AccountKind): Promise<string> {
    return (await this.load()).preferred[kind] ?? kind;
  }

  /** Takes these turns of a1pa's in charge, each once. The agents of those not known before. */
  async handOver(turns: readonly { agentId: string; wait: Wait }[]): Promise<string[]> {
    const taken: string[] = [];
    await this.change((data) => {
      const known = new Set(data.handedOver);
      for (const { agentId, wait } of turns) {
        if (wait.handed === null || known.has(wait.handed)) continue;
        data.waits[agentId] = wait;
        data.handedOver.push(wait.handed);
        taken.push(agentId);
      }
    });
    return taken;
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
        preferred: {},
        handedOver: [],
        toOpen: null,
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
      return writeWhole(this.file(), JSON.stringify(data, null, 2));
    });
    this.writing = this.pending.catch(() => undefined);
    await this.pending;
  }
  private pending: Promise<void> | null = null;
}

let shared: AccountStore | null = null;

/** The plugin's one store: a second instance would write over the first one's file. */
export function accountStore(): AccountStore {
  shared ??= new AccountStore(resolveHome(process.env));
  return shared;
}
