import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const discordSettings = defineSettings({
  id: "discord",
  scope: "host",
  version: 1,
  schema: z.object({
    enabled: z.boolean().default(true),
    /** Off, every chat sends at once, as in a1pa. */
    askBeforeSending: z.boolean().default(true),
  }),
});

/**
 * How Paseo reaches the Discord client. `shared`: the bridge discord-phoenix-mcp shares between
 * apps. `vencord`: the bridge of the Vencord plugin.
 */
export const discordLinkSchema = z.enum(["shared", "vencord"]);
export type DiscordLink = z.infer<typeof discordLinkSchema>;

export const discordStatus = defineRpc({
  name: "discord.status",
  input: z.object({}),
  output: z.object({ link: discordLinkSchema.nullable() }),
});

export const DRAFT_ROW = { kind: "discord-draft", version: 1 } as const;

/** A message an agent wants to send in the user's name. It leaves only when the user says so. */
export const draftSchema = z.object({
  id: z.string(),
  channelId: z.string(),
  /** Who gets it, as Discord names the channel; null when Discord did not say. */
  recipient: z.string().nullable(),
  replyTo: z.string().nullable(),
  content: z.string(),
  /** `unconfirmed`: Discord refused, or did not say whether the message left. */
  /** It left without a card, because the user allowed this chat to send. */
  isAllowed: z.boolean(),
  state: z.enum(["waiting", "sending", "sent", "unconfirmed", "refused"]),
});
export type Draft = z.infer<typeof draftSchema>;

export const answerDraft = defineRpc({
  name: "discord.draft.answer",
  input: z.object({
    agentId: z.string(),
    id: z.string(),
    /** `always` sends this message, and lets this chat send the next ones without asking. */
    answer: z.enum(["send", "always", "refuse"]),
  }),
  output: z.object({
    /** `closed`: Discord does not answer, the draft still waits. `gone`: it waits no more. */
    outcome: z.enum(["done", "closed", "gone"]),
  }),
});
export type DraftAnswer = z.output<typeof answerDraft.input>;

/** The chats the user allowed to send without asking. */
export const listAllowedChats = defineRpc({
  name: "discord.allowed.list",
  input: z.object({}),
  output: z.object({ chats: z.array(z.object({ agentId: z.string(), title: z.string() })) }),
});

export const removeAllowedChat = defineRpc({
  name: "discord.allowed.remove",
  input: z.object({ agentId: z.string() }),
  output: z.object({}),
});
