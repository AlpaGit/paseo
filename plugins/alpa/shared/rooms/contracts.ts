import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const MAX_POST_CHARS = 20_000;

/** Who wrote a post, named as the room named them then. */
export const authorSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user") }),
  z.object({ kind: z.literal("agent"), agentId: z.string(), name: z.string() }),
]);
export type Author = z.infer<typeof authorSchema>;

export const postSchema = z.object({
  /** Where the post stands in the room: later posts have a higher one. */
  at: z.number(),
  time: z.number(),
  author: authorSchema,
  text: z.string(),
});
export type Post = z.infer<typeof postSchema>;

export const memberSchema = z.object({
  agentId: z.string(),
  /** What follows the @, unique in the room. It comes from the chat's title. */
  name: z.string(),
  title: z.string().nullable(),
  isWorking: z.boolean(),
  /** A disconnected member neither reads nor posts, and gets nothing. */
  isConnected: z.boolean(),
});
export type Member = z.infer<typeof memberSchema>;

export const roomSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  /** Holds the chats of a project; else the ones the user put in it. */
  isProject: z.boolean(),
  lastPostAt: z.number().nullable(),
});
export type RoomSummary = z.infer<typeof roomSummarySchema>;

export const followRooms = defineSubscription({
  name: "rooms.follow",
  input: z.object({}),
  event: z.object({ rooms: z.array(roomSummarySchema) }),
});

export const roomEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("members"), members: z.array(memberSchema) }),
  /** The latest posts when the room opens, then each new one. */
  z.object({ type: z.literal("latest"), posts: z.array(postSchema), hasOlder: z.boolean() }),
  z.object({ type: z.literal("posted"), post: postSchema }),
  /** Two members who only answer each other, by name, and how many posts that makes. */
  z.object({
    type: z.literal("exchange"),
    exchange: z.object({ agentIds: z.array(z.string()), posts: z.number() }).nullable(),
  }),
]);
export type RoomEvent = z.infer<typeof roomEventSchema>;

export const watchRoom = defineSubscription({
  name: "rooms.watch",
  input: z.object({ roomId: z.string() }),
  event: roomEventSchema,
});

export const olderPosts = defineRpc({
  name: "rooms.older",
  input: z.object({ roomId: z.string(), before: z.number() }),
  output: z.object({ posts: z.array(postSchema), hasOlder: z.boolean() }),
});

export const postInRoom = defineRpc({
  name: "rooms.post",
  input: z.object({ roomId: z.string(), text: z.string().trim().min(1).max(MAX_POST_CHARS) }),
  output: z.object({
    /** The members named that could not be reached. */
    unreached: z.array(z.string()),
  }),
});

export const createRoom = defineRpc({
  name: "rooms.create",
  input: z.object({ name: z.string().trim().min(1).max(60) }),
  output: z.object({ roomId: z.string() }),
});

export const removeRoom = defineRpc({
  name: "rooms.remove",
  input: z.object({ roomId: z.string() }),
  output: z.object({}),
});

export const changeMember = defineRpc({
  name: "rooms.member",
  input: z.object({
    roomId: z.string(),
    agentId: z.string(),
    change: z.enum(["add", "remove", "connect", "disconnect"]),
  }),
  output: z.object({}),
});
export type MemberChange = z.infer<typeof changeMember.input>;

/** The room a chat is in, made when its project has none yet. Null when it is in none. */
export const roomOfChat = defineRpc({
  name: "rooms.of",
  input: z.object({ agentId: z.string() }),
  output: z.object({ roomId: z.string().nullable() }),
});
