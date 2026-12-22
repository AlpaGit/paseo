import { z } from "zod";

const id = z.string().regex(/^\d{1,25}$/, "A Discord ID is a number");

export const BRIDGE_ACTIONS = [
  "me",
  "guilds",
  "dms",
  "channels",
  "members",
  "read",
  "search_guild",
  "search_channel",
  "send",
] as const;

export const querySchema = z.object({
  action: z.enum([...BRIDGE_ACTIONS, "notes"]),
  guild_id: id
    .optional()
    .describe("Server: channels, members, search_guild, and send to a server's channel."),
  channel_id: id.optional().describe("Channel or DM: read, send, both searches."),
  query: z.string().max(500).optional().describe("Words to search, or a name for members."),
  author_id: id.optional().describe("Searches: only this author."),
  has: z.enum(["link", "embed", "file", "image", "video", "sound"]).optional(),
  limit: z.number().int().min(1).max(150).optional().describe("Default 50; read takes up to 100."),
  before: id.optional().describe("read: messages older than this one."),
  after: id.optional().describe("read: messages newer than this one."),
  around: id.optional().describe("read: messages around this one."),
  offset: z.number().int().min(0).optional().describe("Searches: skip results, 25 a page."),
  content: z.string().max(20_000).optional().describe("send: the message, in Markdown."),
  reply_to: id.optional().describe("send: the message it answers."),
  slug: z.string().max(100).optional().describe("notes: the note to read; none lists them."),
});

export type DiscordQuery = z.output<typeof querySchema>;
export type BridgeQuery = Omit<DiscordQuery, "action" | "slug"> & {
  action: (typeof BRIDGE_ACTIONS)[number];
};

/** The Discord plugins name the same fields in camel case. */
export function pluginPayload(query: BridgeQuery): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(query).map(([name, value]) => [
      name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()),
      value,
    ]),
  );
}
