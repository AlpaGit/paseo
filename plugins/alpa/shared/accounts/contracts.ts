import { defineRpc, defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const accountKindSchema = z.enum(["claude", "codex", "google"]);
export type AccountKind = z.infer<typeof accountKindSchema>;

/** Agent metadata: the account the chat runs on. Absent on a chat that never opened. */
export const ACCOUNT_KEY = "alpa.account";
/** Agent metadata: the agent's own id, which a composer item is not told. */
export const AGENT_KEY = "alpa.agent";

export const usageWindowSchema = z.object({
  id: z.string(),
  label: z.string(),
  usedPct: z.number(),
  resetsAt: z.number().nullable(),
  durationSeconds: z.number().nullable(),
});
export type UsageWindow = z.infer<typeof usageWindowSchema>;

/**
 * `expired`: the login works but its token waits for the CLI to refresh it, so the numbers are the
 * last ones read. `unknown`: not read yet.
 */
export const accountStateSchema = z.enum(["ready", "expired", "error", "signed_out", "unknown"]);
export type AccountState = z.infer<typeof accountStateSchema>;

export const accountViewSchema = z.object({
  id: z.string(),
  kind: accountKindSchema,
  /** Null until the user names it; the UI then shows the email. */
  name: z.string().nullable(),
  isDefault: z.boolean(),
  /** New chats start on it. */
  isPreferred: z.boolean(),
  /** a1pa's own: one login, in a1pa's folder. */
  isShared: z.boolean(),
  email: z.string().nullable(),
  plan: z.string().nullable(),
  state: accountStateSchema,
  windows: z.array(usageWindowSchema),
  readAt: z.number().nullable(),
  limitedUntil: z.number().nullable(),
  /** Automatic switching never picks it. */
  manualOnly: z.boolean(),
  /** Another account signed in to the same subscription. */
  sameAs: z.string().nullable(),
});
export type AccountView = z.infer<typeof accountViewSchema>;

export const listAccounts = defineRpc({
  name: "accounts.list",
  input: z.object({
    agentId: z.string().optional(),
    /** The one the chat runs, since a limit may bind only some models. */
    model: z.string().optional(),
    /** Only these accounts; the others are neither read nor returned. */
    kind: accountKindSchema.optional(),
    /** The user asked to see the numbers: Google's are read then only, which starts its CLI. */
    asked: z.boolean().optional(),
  }),
  output: z.object({
    accounts: z.array(accountViewSchema),
    /** The account the chat's running process uses, when it differs from the one chosen. */
    running: z.string().nullable(),
    /** Some numbers are still being read: ask again shortly. */
    refreshing: z.boolean(),
  }),
});

export const addAccount = defineRpc({
  name: "accounts.add",
  input: z.object({ kind: accountKindSchema, name: z.string().trim().min(1).max(40) }),
  output: z.object({ id: z.string() }),
});

export const updateAccount = defineRpc({
  name: "accounts.update",
  input: z.object({
    id: z.string(),
    name: z.string().trim().min(1).max(40).optional(),
    manualOnly: z.boolean().optional(),
    preferred: z.literal(true).optional(),
  }),
  output: z.object({}),
});

export const removeAccount = defineRpc({
  name: "accounts.remove",
  /** `cutTurns`: the user was told that chats are at work on the account, and accepts it. */
  input: z.object({ id: z.string(), cutTurns: z.boolean().optional() }),
  /**
   * `working`: chats at work on the account; above 0, nothing was removed. Nor when `isLoginHeld`:
   * a1pa could not be given the latest login.
   */
  output: z.object({ working: z.number(), isLoginHeld: z.boolean().optional() }),
});

export const switchAccount = defineRpc({
  name: "accounts.switch",
  input: z.object({ agentId: z.string(), accountId: z.string() }),
  output: z.object({ applied: z.enum(["now", "after_turn", "next_open"]) }),
});

export const loginErrorSchema = z.enum([
  "cli_missing",
  "no_page",
  "code_format",
  "code_refused",
  "device_code_off",
  "ended",
  "failed",
]);
export type LoginError = z.infer<typeof loginErrorSchema>;

export const loginViewSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("starting") }),
  z.object({
    state: z.literal("waiting"),
    url: z.string(),
    /** A code to type on the page. */
    code: z.string().nullable(),
    /** The page shows a code to paste back. */
    asksCode: z.boolean(),
  }),
  z.object({ state: z.literal("done") }),
  z.object({ state: z.literal("failed"), error: loginErrorSchema }),
]);
export type LoginView = z.infer<typeof loginViewSchema>;

/**
 * Follows an account's sign-in, starting it when none runs. The sign-in outlives the subscription:
 * a phone drops its connection while the user is in the browser, and comes back to the same one.
 */
export const followLogin = defineSubscription({
  name: "accounts.login",
  input: z.object({ accountId: z.string(), method: z.enum(["browser", "code"]) }),
  event: loginViewSchema,
});

export const submitLoginCode = defineRpc({
  name: "accounts.login.code",
  input: z.object({ accountId: z.string(), code: z.string() }),
  output: z.object({ error: loginErrorSchema.nullable() }),
});

export const cancelLogin = defineRpc({
  name: "accounts.login.cancel",
  input: z.object({ accountId: z.string() }),
  output: z.object({}),
});

export const switchingSettings = defineSettings({
  id: "accounts",
  scope: "host",
  version: 1,
  schema: z.object({
    auto: z.boolean().default(false),
    /** Percent of a window, the 5-hour one and any other without its own threshold. */
    threshold: z.number().min(50).max(99).default(90),
    /** Percent of a weekly window; null follows `threshold`. */
    weekThreshold: z.number().min(50).max(99).nullable().default(null),
  }),
});
export type SwitchingSettings = z.infer<typeof switchingSettings.schema>;

export const SWITCH_ROW = { kind: "account-switch", version: 1 } as const;

const rowAccountSchema = z.object({
  kind: accountKindSchema,
  name: z.string().nullable(),
  email: z.string().nullable(),
});
export type RowAccount = z.infer<typeof rowAccountSchema>;

/** Why a turn that failed goes on by itself later. */
export const failureCauseSchema = z.enum(["network", "busy", "server", "process"]);
export type FailureCause = z.infer<typeof failureCauseSchema>;

/** `over`: something else took its place, a message of the user's for one. */
export const waitStateSchema = z.enum(["open", "resumed", "stopped", "over"]);
export type WaitState = z.infer<typeof waitStateSchema>;

export const stopWaiting = defineRpc({
  name: "accounts.wait.stop",
  input: z.object({ agentId: z.string() }),
  /** False when the chat had already gone on. */
  output: z.object({ stopped: z.boolean() }),
});

/** The line in the chat. The app words it, so it follows the reader's language. */
export const switchRowSchema = z.object({
  event: z.enum([
    "moved",
    "waiting",
    "blocked",
    "new_session",
    "session_refused",
    "retrying",
    "gave_up",
  ]),
  reason: z.enum([
    "manual",
    "limit",
    "threshold",
    "reset",
    "removed",
    "removed_at_work",
    "failure",
  ]),
  from: rowAccountSchema,
  to: rowAccountSchema.nullable(),
  window: usageWindowSchema.nullable(),
  threshold: z.number().nullable(),
  /** When a wait ends or a limit resets. */
  until: z.number().nullable(),
  /** Where a wait stands; null for a line that waits for nothing. */
  wait: waitStateSchema.nullable().default(null),
  cause: failureCauseSchema.nullable().default(null),
  /** Which try comes next, out of how many. */
  tries: z.object({ next: z.number(), max: z.number() }).nullable().default(null),
});
export type SwitchRow = z.infer<typeof switchRowSchema>;
