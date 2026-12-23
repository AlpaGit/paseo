import { randomUUID } from "node:crypto";
import type {
  AgentToolContext,
  PluginHandlerContext,
  PluginNotifications,
} from "@getpaseo/plugin/server";
import type {
  Author,
  Member,
  MemberChange,
  Post,
  RoomEvent,
  RoomSummary,
} from "../../shared/rooms/contracts.js";
import { enqueue, steer } from "../decisions/delivery.js";
import { pluginMessageId } from "../message-origin.js";
import { listChats } from "./chats.js";
import type { RoomLog } from "./log.js";
import { membersOf, mentioned, placeByRule, placeOf, type Chat, type Place } from "./members.js";
import {
  DISCONNECTED,
  membersAnswer,
  mentionMessage,
  NO_ROOM,
  NOTHING_YET,
  postedAnswer,
  readAnswer,
  userMessage,
} from "./prompt.js";
import type { Delivery, Room, RoomStore } from "./store.js";

type Paseo = PluginHandlerContext["paseo"];
type Chats = ReadonlyMap<string, Chat>;
type Caller = Pick<AgentToolContext, "agent" | "paseo">;

/** About 5,000 tokens. */
const PAGE_CHARS = 20_000;
/** What a member that never read the room is given of it. */
const FIRST_POSTS = 30;
const SCREEN_POSTS = 50;
/** How many posts two members write to each other before the user hears of it. */
const LONG_EXCHANGE = 20;
/** Two members who wrote to each other this long ago start a new exchange. */
const EXCHANGE_GAP_MS = 60 * 60 * 1000;

interface Exchange {
  agentIds: [string, string];
  posts: number;
  lastAt: number;
}

interface Watcher {
  paseo: Paseo;
  push(event: RoomEvent): void;
}

interface Seat {
  room: Room;
  members: Member[];
  self: Member;
}

interface Deps {
  store: RoomStore;
  log: RoomLog;
  notifications: PluginNotifications;
  now(): number;
  warn(message: string, error: unknown): void;
}

/** What agents and the user say in rooms, and who it reaches. Nothing runs between two calls. */
export class RoomsRuntime {
  private readonly followers = new Set<(rooms: RoomSummary[]) => void>();
  private readonly watchers = new Map<string, Set<Watcher>>();
  /** By room, the pairs who write to each other since the user last spoke there. */
  private readonly exchanges = new Map<string, Map<string, Exchange>>();

  constructor(private readonly deps: Deps) {}

  async post({ agent, paseo }: Caller, text: string): Promise<string> {
    const seat = await this.seat({ agent, paseo }, { makes: true });
    if (typeof seat === "string") return seat;
    const { room, members, self } = seat;
    await this.write(room, { kind: "agent", agentId: agent.id, name: self.name }, text);
    const named = mentioned(text, members).filter(({ agentId }) => agentId !== agent.id);
    const connected = named.filter(({ isConnected }) => isConnected);
    const message = mentionMessage({ room: room.name, name: self.name, agentId: agent.id, text });
    const failed = await this.deliver(paseo, connected, { fromAgentId: agent.id, text: message });
    const reached = connected.filter((member) => !failed.includes(member));
    return postedAnswer({
      room: room.name,
      reached: reached.map(({ name }) => name),
      disconnected: named.filter(({ isConnected }) => !isConnected).map(({ name }) => name),
      failed: failed.map(({ name }) => name),
      exchange: this.countExchanges(room, self, reached),
    });
  }

  async read(caller: Caller): Promise<string> {
    const seat = await this.seat(caller, { makes: false });
    if (typeof seat === "string") return seat;
    const { room, members, self } = seat;
    const isOther = ({ author }: Post) => author.kind === "user" || author.agentId !== self.agentId;
    const mark = room.read[self.agentId];
    let chars = 0;
    const fits = (post: Post) => {
      if (isOther(post)) chars += post.text.length;
      return chars <= PAGE_CHARS || chars === post.text.length;
    };
    let posts: Post[];
    let end: number;
    let hasOlder = false;
    let hasMore = false;
    if (mark === undefined) {
      const page = await this.deps.log.readBefore(room.id, Infinity, FIRST_POSTS);
      const others = page.posts.filter(isOther);
      const first = others.findLastIndex((post) => !fits(post)) + 1;
      posts = others.slice(first);
      end = page.end;
      hasOlder = page.hasMore || first > 0;
    } else {
      const page = await this.deps.log.readFrom(room.id, mark, fits);
      posts = page.posts.filter(isOther);
      ({ end, hasMore } = page);
    }
    if (end !== mark) {
      room.read[self.agentId] = Math.max(end, room.read[self.agentId] ?? 0);
      await this.deps.store.save();
    }
    if (posts.length === 0) return `Nothing new in room "${room.name}".`;
    return readAnswer({ posts, members, hasOlder, hasMore });
  }

  async members(caller: Caller): Promise<string> {
    const seat = await this.seat(caller, { makes: false });
    if (typeof seat === "string") return seat;
    return membersAnswer(seat.room.name, seat.members, caller.agent.id);
  }

  /** The user's words: they stay in the room, and go to the members they name. */
  async postAsUser(paseo: Paseo, roomId: string, text: string): Promise<string[]> {
    await this.deps.store.load();
    const room = this.room(roomId);
    const named = mentioned(text, await this.membersNow(paseo, room));
    await this.write(room, { kind: "user" }, text);
    if (this.exchanges.delete(room.id)) this.emitExchange(room.id);
    const connected = named.filter(({ isConnected }) => isConnected);
    const failed = await this.deliver(paseo, connected, {
      fromAgentId: null,
      text: userMessage(room.name, text),
    });
    return named
      .filter((member) => !member.isConnected || failed.includes(member))
      .map(({ name }) => name);
  }

  async older(roomId: string, before: number): Promise<{ posts: Post[]; hasOlder: boolean }> {
    const { posts, hasMore } = await this.deps.log.readBefore(roomId, before, SCREEN_POSTS);
    return { posts, hasOlder: hasMore };
  }

  async create(name: string): Promise<string> {
    await this.deps.store.load();
    const room = this.addRoom({ name, projectKey: null });
    await this.changed();
    return room.id;
  }

  async remove(roomId: string): Promise<void> {
    const { store, log } = this.deps;
    await store.load();
    store.data.rooms = store.data.rooms.filter(({ id }) => id !== roomId);
    this.exchanges.delete(roomId);
    await this.changed();
    await log.remove(roomId);
  }

  /** Where a room's log ends; null for a room that is not here. */
  async sizeOf(roomId: string): Promise<number | null> {
    await this.deps.store.load();
    return this.deps.store.room(roomId) ? this.deps.log.size(roomId) : null;
  }

  /**
   * A room from elsewhere, with its log. One that is here already keeps what the user made of it,
   * and stays as it is when someone spoke there since it was `before` long. Says whether it came.
   * `renewed`: its members and what each read come again too.
   */
  async bring(
    room: Room,
    log: { file: string; size: number; before: number },
    renewed = false,
  ): Promise<boolean> {
    const { store } = this.deps;
    await store.load();
    const here = store.room(room.id);
    if (!(await this.deps.log.replace(room.id, log, here ? log.before : null))) return false;
    const others = this.rooms().filter(({ id }) => id !== room.id);
    const taken = new Set(others.flatMap(({ added }) => added));
    const added = room.added.filter((agentId) => !taken.has(agentId));
    if (here && renewed) Object.assign(here, room, { projectKey: here.projectKey, added });
    else if (here) here.lastPostAt = room.lastPostAt;
    else {
      const hasRoom = this.rooms().some(({ projectKey }) => projectKey === room.projectKey);
      this.rooms().push({
        ...room,
        projectKey: hasRoom ? null : room.projectKey,
        added,
      });
    }
    await this.changed();
    return true;
  }

  /** Removes a room whose log still ends at one of `ends`. Says whether it is gone. */
  async takeBack(roomId: string, ends: readonly number[]): Promise<boolean> {
    const size = await this.sizeOf(roomId);
    if (size === null) return true;
    if (!ends.includes(size)) return false;
    await this.remove(roomId);
    return true;
  }

  /** The room a chat is in, for the user to open: its project's is made if it has none. */
  async roomOf(paseo: Paseo, agentId: string): Promise<string | null> {
    await this.deps.store.load();
    const chats = await listChats(paseo);
    const chat = chats.get(agentId);
    const place = chat && placeOf(chat, chats, this.rooms());
    if (!place) return null;
    const room = this.roomAt(place);
    await this.changed();
    return room.id;
  }

  async change(paseo: Paseo, { roomId, agentId, change }: MemberChange): Promise<void> {
    await this.deps.store.load();
    const chats = await listChats(paseo);
    const room = this.room(roomId);
    const without = (ids: readonly string[]) => ids.filter((id) => id !== agentId);
    if (change === "connect") room.disconnected = without(room.disconnected);
    if (change === "disconnect") room.disconnected = [...without(room.disconnected), agentId];
    if (change === "add") {
      // A chat is in one room at most, and leaves nothing behind in the one it was in.
      for (const other of this.rooms()) {
        other.added = without(other.added);
        if (other !== room) other.disconnected = without(other.disconnected);
      }
      room.added.push(agentId);
      room.removed = without(room.removed);
    }
    if (change === "remove") {
      room.added = without(room.added);
      room.disconnected = without(room.disconnected);
      const chat = chats.get(agentId);
      const place = chat && placeByRule(chat, chats, this.rooms());
      const isThereByRule = place && "room" in place && place.room === room;
      if (isThereByRule) room.removed = [...without(room.removed), agentId];
    }
    if (change !== "connect") this.forgetExchanges(agentId);
    await this.changed();
    await this.emitMembers();
  }

  /** An archived chat leaves its room, and comes back to it by the rule alone. */
  async archived(agentId: string): Promise<void> {
    const { store } = this.deps;
    await store.load();
    let isKnown = false;
    for (const room of this.rooms()) {
      const isIn = (ids: readonly string[]) => ids.includes(agentId);
      if (![room.added, room.removed, room.disconnected].some(isIn) && !(agentId in room.read))
        continue;
      isKnown = true;
      const without = (ids: readonly string[]) => ids.filter((id) => id !== agentId);
      room.added = without(room.added);
      room.removed = without(room.removed);
      room.disconnected = without(room.disconnected);
      delete room.read[agentId];
    }
    const outbox = store.data.outbox.filter((delivery) => delivery.agentId !== agentId);
    this.forgetExchanges(agentId);
    if (isKnown || outbox.length < store.data.outbox.length) {
      store.data.outbox = outbox;
      await store.save();
    }
    await this.emitMembers();
  }

  /** What a stop left between a post and Paseo's queue goes on its way. */
  async daemonStarted(paseo: Paseo): Promise<void> {
    await this.deps.store.load();
    await this.send(paseo, [...this.deps.store.data.outbox]);
  }

  async follow(listener: (rooms: RoomSummary[]) => void): Promise<() => void> {
    await this.deps.store.load();
    this.followers.add(listener);
    listener(this.summaries());
    return () => this.followers.delete(listener);
  }

  async watch(roomId: string, watcher: Watcher): Promise<() => void> {
    await this.deps.store.load();
    const room = this.room(roomId);
    // From before the first read: a post that comes meanwhile is sent twice rather than missed.
    const watchers = this.watchers.get(roomId) ?? new Set();
    this.watchers.set(roomId, watchers.add(watcher));
    watcher.push({ type: "members", members: await this.membersNow(watcher.paseo, room) });
    const { posts, hasMore } = await this.deps.log.readBefore(roomId, Infinity, SCREEN_POSTS);
    watcher.push({ type: "latest", posts, hasOlder: hasMore });
    this.emitExchange(roomId);
    return () => {
      watchers.delete(watcher);
      if (watchers.size === 0) this.watchers.delete(roomId);
    };
  }

  /** The rooms on screen show who is in them now. Nothing is read when none is. */
  async emitMembers(): Promise<void> {
    const [watchers] = this.watchers.values();
    const [first] = watchers ?? [];
    if (!first) return;
    const chats = await listChats(first.paseo);
    for (const room of this.rooms())
      this.emit(room.id, { type: "members", members: membersOf(room, chats, this.rooms()) });
  }

  private rooms(): Room[] {
    return this.deps.store.data.rooms;
  }

  private room(roomId: string): Room {
    const room = this.deps.store.room(roomId);
    if (!room) throw new Error("This room is gone");
    return room;
  }

  private async membersNow(paseo: Paseo, room: Room): Promise<Member[]> {
    return membersOf(room, await listChats(paseo), this.rooms());
  }

  private addRoom({ name, projectKey }: Pick<Room, "name" | "projectKey">): Room {
    const room: Room = {
      id: randomUUID(),
      name,
      projectKey,
      createdAt: this.deps.now(),
      lastPostAt: null,
      added: [],
      removed: [],
      disconnected: [],
      read: {},
    };
    this.rooms().push(room);
    return room;
  }

  private roomAt(place: Place): Room {
    if ("room" in place) return place.room;
    return this.addRoom({ name: place.project.name, projectKey: place.project.key });
  }

  /** The caller's place in its room, or what to tell it when it has none. */
  private async seat(
    { agent, paseo }: Caller,
    options: { makes: boolean },
  ): Promise<Seat | string> {
    await this.deps.store.load();
    const chats: Chats = await listChats(paseo);
    const chat = chats.get(agent.id);
    const place = chat && placeOf(chat, chats, this.rooms());
    if (!chat || !place) return NO_ROOM;
    if (!("room" in place) && !options.makes) return NOTHING_YET;
    const room = this.roomAt(place);
    // An imported chat is no member by its project alone: one that speaks up becomes one.
    const joins = chat.isImported && !room.added.includes(chat.id);
    if (joins) room.added.push(chat.id);
    const members = membersOf(room, chats, this.rooms());
    const self = members.find(({ agentId }) => agentId === agent.id);
    if (!self) return NO_ROOM;
    if (joins || !("room" in place)) {
      await this.changed();
      this.emit(room.id, { type: "members", members });
    }
    return self.isConnected ? { room, members, self } : DISCONNECTED;
  }

  private async write(room: Room, author: Author, text: string): Promise<void> {
    const time = this.deps.now();
    const post = await this.deps.log.append(room.id, { time, author, text });
    room.lastPostAt = time;
    await this.changed();
    this.emit(room.id, { type: "posted", post });
  }

  /** Gives the members it could not reach. */
  private async deliver(
    paseo: Paseo,
    members: readonly Member[],
    message: Pick<Delivery, "fromAgentId" | "text">,
  ): Promise<Member[]> {
    if (members.length === 0) return [];
    const deliveries = members.map(({ agentId }) => ({
      ...message,
      id: pluginMessageId("rooms"),
      agentId,
    }));
    this.deps.store.data.outbox.push(...deliveries);
    await this.deps.store.save();
    const failed = await this.send(paseo, deliveries);
    return members.filter(({ agentId }) => failed.includes(agentId));
  }

  /** Hands messages to Paseo's own durable queue. A failure is told, not tried for ever. */
  private async send(paseo: Paseo, deliveries: readonly Delivery[]): Promise<string[]> {
    if (deliveries.length === 0) return [];
    const failed: string[] = [];
    await Promise.all(
      deliveries.map(async (delivery) => {
        try {
          await sendOne(paseo, delivery);
        } catch (error) {
          failed.push(delivery.agentId);
          this.deps.warn(`agent ${delivery.agentId} was not reached`, error);
        }
      }),
    );
    const { data } = this.deps.store;
    data.outbox = data.outbox.filter((delivery) => !deliveries.includes(delivery));
    await this.deps.store.save();
    return failed;
  }

  /**
   * No limit stops two agents: what they do may be long and useful. Past a while the agent is told,
   * and the user hears of it once in each stretch, to disconnect one of them if it goes nowhere.
   */
  private countExchanges(
    room: Room,
    self: Member,
    reached: readonly Member[],
  ): { name: string; posts: number } | null {
    const now = this.deps.now();
    const pairs = this.exchanges.get(room.id) ?? new Map<string, Exchange>();
    this.exchanges.set(room.id, pairs);
    let longest: { name: string; posts: number } | null = null;
    for (const other of reached) {
      const agentIds: [string, string] =
        self.agentId < other.agentId
          ? [self.agentId, other.agentId]
          : [other.agentId, self.agentId];
      const key = agentIds.join();
      const before = pairs.get(key);
      const isGoingOn = before !== undefined && now - before.lastAt < EXCHANGE_GAP_MS;
      const posts = isGoingOn ? before.posts + 1 : 1;
      pairs.set(key, { agentIds, posts, lastAt: now });
      if (posts >= LONG_EXCHANGE && posts > (longest?.posts ?? 0))
        longest = { name: other.name, posts };
      if (posts % LONG_EXCHANGE === 0) this.tellOfExchange(room, [self.name, other.name], posts);
    }
    if (longest) this.emitExchange(room.id);
    return longest;
  }

  private tellOfExchange(room: Room, names: readonly string[], posts: number): void {
    this.deps.notifications
      .send({
        title: room.name,
        body: `${names.map((name) => `@${name}`).join(" and ")} wrote ${posts} times to each other.`,
        key: `exchange-${room.id}`,
        open: { type: "screen", screenId: "rooms", params: { room: room.id } },
      })
      .catch((error: unknown) => this.deps.warn("could not notify of an exchange", error));
  }

  private forgetExchanges(agentId: string): void {
    for (const [roomId, pairs] of this.exchanges) {
      const sizeBefore = pairs.size;
      for (const [key, { agentIds }] of pairs) if (agentIds.includes(agentId)) pairs.delete(key);
      if (pairs.size < sizeBefore) this.emitExchange(roomId);
    }
  }

  private emitExchange(roomId: string): void {
    const pairs = [...(this.exchanges.get(roomId)?.values() ?? [])];
    const longest = pairs
      .filter(({ posts }) => posts >= LONG_EXCHANGE)
      .sort((left, right) => right.posts - left.posts)[0];
    const exchange = longest ? { agentIds: longest.agentIds, posts: longest.posts } : null;
    this.emit(roomId, { type: "exchange", exchange });
  }

  private emit(roomId: string, event: RoomEvent): void {
    for (const watcher of this.watchers.get(roomId) ?? []) watcher.push(event);
  }

  private summaries(): RoomSummary[] {
    return this.rooms()
      .map(({ id, name, projectKey, lastPostAt, createdAt }) => ({
        summary: { id, name, isProject: projectKey !== null, lastPostAt },
        latest: lastPostAt ?? createdAt,
      }))
      .sort((left, right) => right.latest - left.latest)
      .map(({ summary }) => summary);
  }

  private changed(): Promise<void> {
    if (this.followers.size > 0) {
      const rooms = this.summaries();
      for (const listener of this.followers) listener(rooms);
    }
    return this.deps.store.save();
  }
}

async function sendOne(paseo: Paseo, delivery: Delivery): Promise<void> {
  const { id, agentId, fromAgentId, text } = delivery;
  if (fromAgentId) {
    // As Paseo's own messages between agents: into the running turn where the provider takes one.
    await paseo.agents
      .ref(agentId)
      .send(text, { messageId: id, sourceAgentId: fromAgentId, activeTurnBehavior: "steer" });
    return;
  }
  await enqueue(paseo, { id, agentId, text });
  // Already in the queue: a refusal here only means that it waits for the turn to end.
  await steer(paseo, { id, agentId, text }).catch(() => undefined);
}
