import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

/** Agent metadata: what the user had begun to write in a1pa. The app takes it once. */
export const DRAFT_KEY = "alpa.switch.draft";

export const stageSchema = z.enum([
  "idle",
  /** a1pa works as usual, and everything it holds comes here. */
  "preparing",
  /** Everything is here; what would stop with a1pa waits for the user's word. */
  "asking",
  /** a1pa begins nothing new, ends what works, then quits. */
  "leaving",
  /** What changed since the preparation comes, and is counted. */
  "checking",
  /** The work goes on here. */
  "starting",
  "done",
  /** Going back to a1pa. */
  "returning",
  /** The move stopped once a1pa had let go: it opens again, as it was. */
  "reopening",
]);
export type Stage = z.infer<typeof stageSchema>;

export const workingSchema = z.object({
  turns: z.array(z.object({ id: z.string(), title: z.string() })),
  left_running: z.array(
    z.object({
      id: z.string().nullable(),
      title: z.string(),
      what: z.string(),
      since: z.number(),
    }),
  ),
  windows: z.boolean(),
});
export type Working = z.infer<typeof workingSchema>;

export const COUNTED = [
  "chats",
  "messages",
  "tasks",
  "wakes",
  "queued",
  "drafts",
  "questions",
  "goals",
  "rooms",
] as const;
export const countSchema = z.object({
  what: z.enum(COUNTED),
  there: z.number(),
  here: z.number(),
});
export type Count = z.infer<typeof countSchema>;

/** Something only the user can finish, or that has no place here. */
export const leftoverSchema = z.object({
  kind: z.enum([
    "account_signed_out",
    "account_folder_gone",
    "account_not_shared",
    "work_list",
    "list_question",
    "mcp_server",
    "project_command",
    "api_chat",
    "switch_strategy",
    "not_started",
    "default_model",
    "dictation_language",
    "colors",
    "text_size",
  ]),
  what: z.string(),
});
export type Leftover = z.infer<typeof leftoverSchema>;

export const problemSchema = z.object({
  /** `other_build`: a1pa has to be started again first, on the version that is installed. */
  kind: z.enum([
    "missing",
    "outdated",
    "other_build",
    "no_answer",
    "gap",
    "no_room",
    "accounts_held",
    "failed",
  ]),
  detail: z.string(),
  /** Of `no_room`, in bytes. */
  room: z.object({ disk: z.string(), needed: z.number(), free: z.number() }).optional(),
});
export type Problem = z.infer<typeof problemSchema>;

export const switchStateSchema = z.object({
  stage: stageSchema,
  /** Of the conversations that come, while they do. */
  done: z.number(),
  total: z.number(),
  title: z.string().nullable(),
  working: workingSchema.nullable(),
  /** Why the last try stopped; a1pa was then left, or put back, as it was. */
  problem: problemSchema.nullable(),
  counts: z.array(countSchema),
  /** Conversations whose work goes on, and those of them that still wait to. */
  goesOn: z.number(),
  waiting: z.number(),
  leftovers: z.array(leftoverSchema),
  /** The user saw how it ended: until then, nothing is tidied. */
  seen: z.boolean(),
  doneAt: z.number().nullable(),
});
export type SwitchState = z.infer<typeof switchStateSchema>;

export const followSwitch = defineSubscription({
  name: "switch.follow",
  input: z.object({}),
  event: switchStateSchema,
});

/** What a1pa holds, before anything is asked. */
export const planSchema = z.object({
  chats: z.number(),
  projects: z.number(),
  accounts: z.number(),
  timers: z.number(),
  /** The projects that get a `paseo.json`. */
  files: z.array(z.object({ folder: z.string(), name: z.string() })),
});
export type SwitchPlan = z.infer<typeof planSchema>;

export const lookAtSwitch = defineRpc({
  name: "switch.look",
  input: z.object({}),
  output: z.union([z.object({ plan: planSchema }), z.object({ problem: problemSchema })]),
});

export const startSwitch = defineRpc({
  name: "switch.start",
  input: z.object({ files: z.array(z.string()) }),
  output: z.object({}),
});

/** What works in a1pa stops where it is; a turn cut goes on here. */
export const switchNow = defineRpc({
  name: "switch.now",
  input: z.object({}),
  output: z.object({}),
});

/** a1pa ends what it does first, whatever it left running included. */
export const switchAtRest = defineRpc({
  name: "switch.rest",
  input: z.object({}),
  output: z.object({}),
});

/** Before a1pa quit: it goes on as if nothing had been asked. */
export const cancelSwitch = defineRpc({
  name: "switch.cancel",
  input: z.object({}),
  output: z.object({}),
});

export const seeSwitch = defineRpc({
  name: "switch.seen",
  input: z.object({}),
  output: z.object({}),
});

/** What a1pa would not have. */
export const lookBack = defineRpc({
  name: "switch.back.look",
  input: z.object({}),
  output: z.object({ goneOn: z.number(), born: z.number() }),
});

export const goBack = defineRpc({
  name: "switch.back",
  input: z.object({}),
  output: z.object({}),
});

/** a1pa's settings that belong to the app, for the one the user looks at. */
export const appSettingsSchema = z.object({
  theme: z.enum(["dark", "light", "auto"]).nullable(),
  language: z.string().nullable(),
  notifications: z.boolean().nullable(),
});
export type AppSettings = z.infer<typeof appSettingsSchema>;
export const readAppSettings = defineRpc({
  name: "switch.settings",
  input: z.object({}),
  output: appSettingsSchema.nullable(),
});
