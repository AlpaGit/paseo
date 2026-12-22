import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PluginHookContext, PluginHookPayload } from "@getpaseo/plugin/server";
import { ACCOUNT_KEY, type SwitchRow } from "../../shared/accounts/contracts.js";
import type { HostUsage } from "./host.js";
import { accountKind } from "../../shared/accounts/names.js";
import { GEMINI_DIR_ENV } from "./logins.js";
import { AccountsRuntime } from "./runtime.js";
import { AccountStore } from "./store.js";
import { UsageReader } from "./usage.js";

type Paseo = PluginHookContext["paseo"];
type Outcome = PluginHookPayload<"agent.turn.after">["outcome"];

const START = Date.parse("2026-12-22T12:00:00Z");
const HOUR = 3_600_000;
const LIMIT: Outcome = {
  kind: "failed",
  error: { message: "You've hit your session limit · resets 3pm", code: "rate_limit" },
};
const FOREIGN: Outcome = {
  kind: "failed",
  error: { message: "invalid_encrypted_content: could not be verified" },
};

let home: string;
beforeEach(async () => {
  vi.useFakeTimers({ now: START, toFake: ["setTimeout", "clearTimeout", "Date"] });
  home = await mkdtemp(path.join(tmpdir(), "alpa-runtime-"));
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(home, { recursive: true, force: true });
});

/** A host with one chat, whose sessions really go through the plugin's open hook. */
async function scenario(options: {
  provider?: string;
  auto?: boolean;
  usage: Record<string, { usedPct: number; resetsAt?: number }>;
  signedOut?: readonly string[];
  /** What the daemon keeps of the chat when this is a restart, its store read again from disk. */
  restarted?: { metadata: Record<string, unknown> };
}) {
  const store = new AccountStore(home);
  const provider = options.provider ?? "claude";
  const kind = accountKind(provider)!;
  if (!options.restarted)
    for (const id of Object.keys(options.usage))
      if (id !== kind) await store.add(kind, id.slice(kind.length + 1));
  const env = { USERPROFILE: home, HOME: home };
  const usage = new UsageReader({
    store,
    signedIn: async (account) => !options.signedOut?.includes(account.id),
    onRead: () => undefined,
    host: () => ({
      launch: async () => null,
      async usage(target): Promise<HostUsage> {
        const folder =
          target.env.CLAUDE_SECURESTORAGE_CONFIG_DIR ??
          target.env.CODEX_HOME ??
          target.env[GEMINI_DIR_ENV];
        const id = folder ? path.basename(folder) : kind;
        const { usedPct, resetsAt = START + 3 * HOUR } = options.usage[id]!;
        const window = {
          id: kind === "google" ? "gemini-5h" : "five_hour",
          label: "Session",
          usedPct,
          resetsAt: new Date(resetsAt).toISOString(),
          durationSeconds: 18_000,
        };
        return [
          {
            sourceId: provider,
            key: id,
            email: `${id}@example.test`,
            readAt: new Date().toISOString(),
            report: { status: "available", windows: [window] },
          },
        ];
      },
    }),
  });
  const runtime = new AccountsRuntime({
    store,
    usage,
    env,
    now: Date.now,
    settings: async () => ({ auto: options.auto ?? true, threshold: 90, weekThreshold: null }),
    log: (message, error) => {
      if (!offline) throw new Error(message, { cause: error });
    },
  });
  /** Paseo takes no message, or takes it and its answer is lost. */
  let offline: "refused" | "answer lost" | null = null;
  const taken = new Set<string>();

  const sent: string[] = [];
  const rows: SwitchRow[] = [];
  const switches: Record<string, unknown>[] = [];
  const providers: Record<string, unknown> = {};
  const launches: Record<string, string>[] = [];
  const agent = {
    id: "chat",
    provider,
    status: options.restarted ? "closed" : "idle",
    model: provider === "antigravity" ? "gemini-4-neon" : "a-model",
    currentModeId: null,
    thinkingOptionId: null,
    archivedAt: null,
    metadata: { ...options.restarted?.metadata } as Record<string, unknown>,
  };
  let reloads = 0;
  let reloadFails = false;
  async function open(reason: "create" | "refresh") {
    const request = {
      ...agent,
      agentId: agent.id,
      reason,
      purpose: "interactive",
      labels: {},
      env: {},
      metadata: { ...agent.metadata },
    } as unknown as PluginHookPayload<"agent.open.before">["request"];
    launches.push((await runtime.beforeOpen(request, paseo))?.env ?? {});
  }
  const handle = {
    id: agent.id,
    get status() {
      return agent.status;
    },
    current: () => ({ ...agent, metadata: { ...agent.metadata } }),
    refresh: async () => null,
    waitForFinish: async () => null,
    async reload() {
      if (reloadFails) throw new Error("no reload");
      reloads++;
      await open("refresh");
    },
    async setMetadata(patch: Record<string, unknown>) {
      Object.assign(agent.metadata, patch);
    },
    // Paseo's queue: it opens a closed chat, and takes an id once.
    async send(text: string, { messageId }: { messageId: string }) {
      if (offline === "refused") throw new Error("offline");
      if (!taken.has(messageId)) {
        taken.add(messageId);
        sent.push(text);
        if (agent.status === "closed") await open("refresh");
        agent.status = "idle";
        runtime.turnStarted(agent.id);
      }
      if (offline) throw new Error("timed out");
    },
    async switchProvider(target: { provider: string }) {
      switches.push(target);
      agent.provider = target.provider;
      runtime.turnStarted(agent.id);
    },
    timeline: { append: async (item: { data: SwitchRow }) => void rows.push(item.data) },
  };
  const paseo = {
    agents: { ref: () => handle },
    config: {
      get: async () => ({ config: { providers } }),
      patch: async (patch: { providers: object }) => Object.assign(providers, patch.providers),
    },
  } as unknown as Paseo;
  runtime.attach(paseo);
  if (!options.restarted) {
    await runtime.views({ asked: true });
    await open("create");
  }

  return {
    agent,
    store,
    runtime,
    sent,
    rows,
    switches,
    providers,
    usage: options.usage,
    /** What the chat's process was last launched with. */
    launch: () => launches.at(-1),
    /** The ids of the messages Paseo took. */
    taken,
    reloads: () => reloads,
    failReload() {
      reloadFails = true;
    },
    setOffline: (state: typeof offline) => {
      offline = state;
    },
    closes() {
      agent.status = "closed";
      runtime.closed(agent.id);
    },
    remove: async (id: string, cutTurns = false, erase = () => store.remove(id)) =>
      runtime.remove(paseo, (await store.find(id))!, { cutTurns, erase }),
    opens: () => open("refresh"),
    account: () => agent.metadata[ACCOUNT_KEY] ?? kind,
    choose: (id: string) => runtime.switchTo(paseo, agent.id, id),
    userWrites: () => runtime.turnStarted(agent.id),
    async turnEnds(outcome: Outcome = { kind: "completed" }) {
      vi.setSystemTime(Date.now() + 1_000);
      const payload = {
        agent: { ...agent, metadata: { ...agent.metadata } },
        turnId: "t",
        outcome,
      };
      await runtime.turnEnded(payload as unknown as PluginHookPayload<"agent.turn.after">, paseo);
    },
  };
}

test("choosing an account reopens the same Claude session with only another login", async () => {
  const chat = await scenario({ usage: { claude: { usedPct: 5 }, "claude-work": { usedPct: 5 } } });
  expect(chat.launch()).toEqual({});
  expect(await chat.choose("claude-work")).toBe("now");
  expect(chat.launch()).toMatchObject({
    CLAUDE_SECURESTORAGE_CONFIG_DIR: chat.store.folder("claude-work"),
  });
  expect(chat.sent).toEqual([]);
  expect(chat.rows).toMatchObject([
    { event: "moved", reason: "manual", from: { name: null }, to: { name: "work" } },
  ]);
});

test("a choice made during a turn waits for its end", async () => {
  const chat = await scenario({ usage: { claude: { usedPct: 5 }, "claude-work": { usedPct: 5 } } });
  chat.agent.status = "running";
  expect(await chat.choose("claude-work")).toBe("after_turn");
  expect(chat.launch()).toEqual({});
  chat.agent.status = "idle";
  await chat.turnEnds();
  expect(chat.launch()).toHaveProperty("CLAUDE_SECURESTORAGE_CONFIG_DIR");
  expect(chat.rows).toHaveLength(1);
});

test("a limit moves the chat to the account with the most room and resumes the turn once", async () => {
  const chat = await scenario({
    usage: { claude: { usedPct: 100 }, "claude-b": { usedPct: 60 }, "claude-c": { usedPct: 10 } },
  });
  chat.userWrites();
  await chat.turnEnds(LIMIT);
  expect(chat.account()).toBe("claude-c");
  expect(chat.sent).toHaveLength(1);
  expect(chat.rows).toMatchObject([{ event: "moved", reason: "limit", to: { name: "c" } }]);
});

test("nothing moves while automatic switching is off, and the line says what to do", async () => {
  const chat = await scenario({
    auto: false,
    usage: { claude: { usedPct: 100 }, "claude-b": { usedPct: 10 } },
  });
  await chat.turnEnds(LIMIT);
  expect(chat.account()).toBe("claude");
  expect(chat.sent).toEqual([]);
  expect(chat.rows).toMatchObject([{ event: "blocked", until: START + 3 * HOUR }]);
});

test("accounts that all refuse are each tried once, then the chat waits for the first reset", async () => {
  const chat = await scenario({
    usage: {
      claude: { usedPct: 100, resetsAt: START + 3 * HOUR },
      // Its numbers lag behind what the provider answers.
      "claude-b": { usedPct: 50, resetsAt: START + 2 * HOUR },
    },
  });
  chat.userWrites();
  await chat.turnEnds(LIMIT);
  expect(chat.account()).toBe("claude-b");
  chat.usage["claude-b"] = { usedPct: 100, resetsAt: START + 2 * HOUR };
  await chat.turnEnds(LIMIT);
  expect(chat.sent).toHaveLength(1);
  expect(chat.rows.at(-1)).toMatchObject({ event: "waiting", until: START + 2 * HOUR + 60_000 });

  chat.usage["claude-b"] = { usedPct: 0, resetsAt: START + 7 * HOUR };
  await vi.advanceTimersByTimeAsync(2 * HOUR + 120_000);
  await vi.waitFor(() => expect(chat.sent).toHaveLength(2));
  expect(chat.account()).toBe("claude-b");
});

test("writing to a waiting chat takes it back from the wait", async () => {
  const chat = await scenario({ usage: { claude: { usedPct: 100, resetsAt: START + HOUR } } });
  await chat.turnEnds(LIMIT);
  chat.userWrites();
  await chat.turnEnds();
  await vi.advanceTimersByTimeAsync(3 * HOUR);
  expect(chat.sent).toEqual([]);
  expect(await chat.store.waits()).toEqual({});
});

test("past the threshold the chat moves between turns, without a prompt, and does not come back", async () => {
  const chat = await scenario({ usage: { claude: { usedPct: 93 }, "claude-b": { usedPct: 40 } } });
  await chat.turnEnds();
  expect(chat.account()).toBe("claude-b");
  expect(chat.sent).toEqual([]);
  expect(chat.rows).toMatchObject([
    { reason: "threshold", threshold: 90, window: { usedPct: 93 } },
  ]);

  chat.usage["claude-b"] = { usedPct: 95 };
  vi.setSystemTime(Date.now() + 10 * 60_000);
  await chat.turnEnds();
  expect(chat.account()).toBe("claude-b");
  expect(chat.rows).toHaveLength(1);
});

test("a Codex chat keeps its session on another account's folder", async () => {
  const chat = await scenario({
    provider: "codex",
    usage: { codex: { usedPct: 5 }, "codex-work": { usedPct: 5 } },
  });
  await chat.choose("codex-work");
  expect(chat.launch()).toMatchObject({ CODEX_HOME: chat.store.folder("codex-work") });
  expect(chat.switches).toEqual([]);
});

test("a Codex session the other account cannot read goes on in a new one, and the chat says so", async () => {
  const chat = await scenario({
    provider: "codex",
    usage: { codex: { usedPct: 5 }, "codex-work": { usedPct: 5 } },
  });
  await chat.choose("codex-work");
  await chat.turnEnds(FOREIGN);
  expect(chat.switches).toMatchObject([{ provider: "codex-alpa-codex-work", model: "a-model" }]);
  expect(chat.providers["codex-alpa-codex-work"]).toMatchObject({
    extends: "codex",
    env: { CODEX_HOME: chat.store.folder("codex-work") },
  });
  expect(chat.rows.at(-1)).toMatchObject({ event: "new_session", to: { name: "work" } });

  await chat.turnEnds(FOREIGN);
  expect(chat.switches).toHaveLength(1);
});

test("a removed account's chat is reopened elsewhere before its login goes", async () => {
  const chat = await scenario({ usage: { claude: { usedPct: 5 }, "claude-work": { usedPct: 5 } } });
  await chat.choose("claude-work");
  const launchAtErase: unknown[] = [];
  await chat.remove("claude-work", false, async () => {
    launchAtErase.push(chat.launch(), chat.account());
    await chat.store.remove("claude-work");
  });
  expect(launchAtErase).toEqual([{}, "claude"]);
  expect(chat.rows.at(-1)).toMatchObject({ reason: "removed", from: { name: "work" } });
});

test("a removal cuts no turn before the user accepts it, and the chat says it did", async () => {
  const chat = await scenario({ usage: { claude: { usedPct: 5 }, "claude-work": { usedPct: 5 } } });
  await chat.choose("claude-work");
  chat.agent.status = "running";
  const before = chat.reloads();
  expect(await chat.remove("claude-work")).toBe(1);
  expect(chat.reloads()).toBe(before);
  expect(chat.account()).toBe("claude-work");
  expect(await chat.store.find("claude-work")).not.toBeNull();

  expect(await chat.remove("claude-work", true)).toBe(0);
  expect(chat.account()).toBe("claude");
  expect(chat.rows.at(-1)).toMatchObject({ reason: "removed_at_work" });
});

test("a chat closed when its account was removed names its new one once opened", async () => {
  const chat = await scenario({ usage: { claude: { usedPct: 5 }, "claude-work": { usedPct: 5 } } });
  await chat.choose("claude-work");
  chat.closes();
  await chat.remove("claude-work");
  expect(chat.account()).toBe("claude-work");
  await chat.opens();
  expect(chat.account()).toBe("claude");
});

test("an account a chat cannot leave is not removed", async () => {
  const chat = await scenario({ usage: { claude: { usedPct: 5 }, "claude-work": { usedPct: 5 } } });
  await chat.choose("claude-work");
  chat.failReload();
  await expect(chat.remove("claude-work")).rejects.toThrow("no reload");
  expect(chat.account()).toBe("claude-work");
  expect(await chat.store.find("claude-work")).not.toBeNull();
});

test("a process left on an account that is gone is reopened, not called moved", async () => {
  const chat = await scenario({ usage: { claude: { usedPct: 5 }, "claude-work": { usedPct: 5 } } });
  await chat.choose("claude-work");
  await chat.store.remove("claude-work");
  const before = chat.reloads();
  expect(await chat.choose("claude")).toBe("now");
  expect(chat.reloads()).toBe(before + 1);
  expect(chat.launch()).toEqual({});
});

const WAITING = { claude: { usedPct: 100, resetsAt: START + HOUR } };
const afterReset = () => vi.advanceTimersByTimeAsync(HOUR + 120_000);

test("a chat closed while it waits is resumed at the reset", async () => {
  const chat = await scenario({ usage: { ...WAITING } });
  await chat.turnEnds(LIMIT);
  chat.closes();
  chat.usage.claude = { usedPct: 0 };
  await afterReset();
  await vi.waitFor(() => expect(chat.sent).toEqual(["Usage limit reset. Resume working."]));
  expect([...chat.taken][0]).toMatch(/^alpa-accounts-/);
});

test("a chat closed while it waits is resumed on the account that is free first", async () => {
  const chat = await scenario({
    usage: {
      claude: { usedPct: 100, resetsAt: START + 5 * HOUR },
      "claude-b": { usedPct: 100, resetsAt: START + HOUR },
    },
  });
  await chat.store.setLimit("claude-b", null, START + HOUR);
  await chat.turnEnds(LIMIT);
  chat.closes();
  chat.usage["claude-b"] = { usedPct: 0 };
  await afterReset();
  await vi.waitFor(() => expect(chat.sent).toHaveLength(1));
  expect(chat.account()).toBe("claude-b");
});

test("a waiting chat the user moves goes on at once on the other account", async () => {
  const chat = await scenario({
    usage: { ...WAITING, "claude-b": { usedPct: 100, resetsAt: START + 2 * HOUR } },
  });
  await chat.store.setLimit("claude-b", null, START + 2 * HOUR);
  await chat.turnEnds(LIMIT);
  await chat.store.clearLimits("claude-b", null);
  chat.usage["claude-b"] = { usedPct: 0 };
  await chat.choose("claude-b");
  await vi.advanceTimersByTimeAsync(1);
  await vi.waitFor(() => expect(chat.sent).toHaveLength(1));
  expect(chat.account()).toBe("claude-b");
});

test("a restart picks the wait up without a client, and the chat is told once", async () => {
  const chat = await scenario({ usage: { ...WAITING } });
  await chat.turnEnds(LIMIT);
  chat.runtime.dispose();
  vi.setSystemTime(START + 2 * HOUR);
  const usage = { claude: { usedPct: 0 } };
  const next = await scenario({ usage, restarted: { metadata: chat.agent.metadata } });
  await vi.advanceTimersByTimeAsync(1);
  await vi.waitFor(() => expect(next.sent).toHaveLength(1));
  await vi.advanceTimersByTimeAsync(HOUR);
  expect(next.sent).toHaveLength(1);
});

test("a message Paseo refuses is kept and sent once it takes them again", async () => {
  const chat = await scenario({ usage: { ...WAITING } });
  await chat.turnEnds(LIMIT);
  chat.usage.claude = { usedPct: 0 };
  chat.setOffline("refused");
  await afterReset();
  await vi.waitFor(async () =>
    expect(Object.values(await chat.store.waits())[0]?.messageId).toBeTruthy(),
  );
  expect(chat.sent).toEqual([]);
  chat.setOffline(null);
  await vi.advanceTimersByTimeAsync(120_000);
  await vi.waitFor(() => expect(chat.sent).toHaveLength(1));
});

test("a message taken whose answer is lost is not sent again", async () => {
  const chat = await scenario({ usage: { ...WAITING } });
  await chat.turnEnds(LIMIT);
  chat.usage.claude = { usedPct: 0 };
  chat.setOffline("answer lost");
  await afterReset();
  await vi.waitFor(() => expect(chat.sent).toHaveLength(1));
  chat.setOffline(null);
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  await vi.waitFor(async () =>
    expect(Object.values(await chat.store.waits())[0]?.messageId).toBeNull(),
  );
  expect(chat.sent).toHaveLength(1);
});

const GOOGLE_LIMIT = (after: string): Outcome => ({
  kind: "failed",
  error: {
    message: `You have exhausted your capacity on this model. Your quota will reset after ${after}.`,
  },
});

test("a Google chat moves with its session, and each account says its folder", async () => {
  const chat = await scenario({
    provider: "antigravity",
    usage: { google: { usedPct: 100 }, "google-b": { usedPct: 10 } },
  });
  expect(chat.launch()).toEqual({ [GEMINI_DIR_ENV]: "" });
  await chat.turnEnds(GOOGLE_LIMIT("2h13m5s"));
  expect(chat.launch()).toMatchObject({ [GEMINI_DIR_ENV]: chat.store.folder("google-b") });
  expect(chat.sent).toHaveLength(1);
  expect(chat.rows).toMatchObject([{ event: "moved", reason: "limit", to: { name: "b" } }]);
  // Gemini is used up there, Claude through the same account is not.
  expect(await chat.store.limitedUntil("google", "gemini-3.8-flash")).not.toBeNull();
  expect(await chat.store.limitedUntil("google", "claude-opus-5-5")).toBeNull();
});

test("a limit of a few seconds is waited out on the same account", async () => {
  const chat = await scenario({
    provider: "antigravity",
    usage: { google: { usedPct: 20 }, "google-b": { usedPct: 10 } },
  });
  await chat.turnEnds(GOOGLE_LIMIT("48s"));
  expect(chat.account()).toBe("google");
  expect(chat.rows).toMatchObject([{ event: "waiting" }]);
  await vi.advanceTimersByTimeAsync(120_000);
  await vi.waitFor(() => expect(chat.sent).toHaveLength(1));
  expect(chat.account()).toBe("google");
});

test("a Google session the other account cannot continue is said so, once moved", async () => {
  const chat = await scenario({
    provider: "antigravity",
    usage: { google: { usedPct: 5 }, "google-b": { usedPct: 5 } },
  });
  const refused: Outcome = {
    kind: "failed",
    error: { message: "INVALID_ARGUMENT (code 400): Corrupted thought signature." },
  };
  await chat.turnEnds(refused);
  expect(chat.rows).toEqual([]);
  await chat.choose("google-b");
  await chat.turnEnds(refused);
  expect(chat.rows.at(-1)).toMatchObject({ event: "session_refused", from: { name: "b" } });
  expect(chat.switches).toEqual([]);
});

test("while the CLI is signed out, a new chat takes a signed-in account and keeps it", async () => {
  const chat = await scenario({
    provider: "antigravity",
    signedOut: ["google"],
    usage: { google: { usedPct: 0 }, "google-b": { usedPct: 10 } },
  });
  expect(chat.launch()).toMatchObject({ [GEMINI_DIR_ENV]: chat.store.folder("google-b") });
  expect(chat.account()).toBe("google-b");
});

test("showing a chat never starts Google's CLI; asking for the numbers does", async () => {
  const chat = await scenario({ provider: "antigravity", usage: { google: { usedPct: 10 } } });
  chat.usage.google = { usedPct: 40 };
  const used = async (request: object) =>
    (await chat.runtime.views(request)).accounts.find(({ id }) => id === "google")?.windows[0]
      ?.usedPct;
  expect(await used({ kind: "google" })).toBe(10);
  expect(await used({ kind: "google", asked: true })).toBe(40);
  expect((await chat.runtime.views({ kind: "claude", asked: true })).accounts).toHaveLength(1);
});
