import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentToolContext } from "@getpaseo/plugin/server";
import type { Draft } from "../../shared/discord/contracts.js";
import { Discord } from "./discord.js";

/** Fake bridges only: no port here is one a real Discord plugin knows. */
let home: string;
let discord: Discord;
const servers: Server[] = [];
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "alpa-discord-"));
});
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.close();
    server.closeAllConnections();
  }
  await rm(home, { recursive: true, force: true });
});

interface Received {
  url: string;
  secret: string | undefined;
  body: unknown;
}

/** An app that listens on this computer and answers `answers[url]`, or what that function gives. */
async function listener(answers: Record<string, unknown>) {
  const received: Received[] = [];
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += String(chunk);
    const url = request.url!;
    const body = text ? JSON.parse(text) : null;
    received.push({ url, secret: request.headers["x-bridge-secret"]?.toString(), body });
    const answer = answers[url];
    response.writeHead(url in answers ? 200 : 404);
    response.end(JSON.stringify((typeof answer === "function" ? answer(body) : answer) ?? {}));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: (server.address() as AddressInfo).port, received, answers };
}

const HEALTH = { server: "discord-phoenix-mcp", sunbirdConnected: true };
const DMS = "Recent DMs (2):\n- channel_id=30 | Alex (@alex, uid=2)\n- channel_id=31 | Sam";

/** The shared bridge, whose answers a test can change. */
async function sharedBridge(tools: Record<string, unknown> = {}) {
  const hub = await listener({ "/health": HEALTH });
  hub.answers["/tool"] = (body: { name: string }) =>
    tools[body.name] ?? { ok: false, error: "unknown" };
  start(hub.port);
  return hub;
}

function start(sharedPort: number): void {
  discord = new Discord({ home, paseoHome: home, sharedPort });
  discord.isEnabled = true;
}

async function call(input: object, agent: object = {}): Promise<string> {
  const query = discord.tool.input.parse(input);
  const context = {
    agent: { id: "agent-a", background: false, ...agent },
    signal: new AbortController().signal,
  } as unknown as AgentToolContext;
  return (await discord.tool.execute(query, context)).text!;
}

/** The chat's cards, as the daemon keeps them. */
function cards(drafts: Draft[]) {
  const held = new Map(drafts.map((draft) => [draft.id, draft]));
  const states: string[] = [];
  return {
    states,
    read: (_agentId: string, id: string) => held.get(id) ?? null,
    async write(_agentId: string, draft: Draft) {
      held.set(draft.id, draft);
      states.push(draft.state);
    },
  };
}

async function vencord(url: string): Promise<void> {
  const folder = path.join(home, "Documents", "discord-notes");
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, "bridge.json"), JSON.stringify({ url, secret: "s3cret" }));
}

const sends = (received: Received[]) =>
  received.filter(({ body }) => (body as { name?: string } | null)?.name === "discord_send");

test("offers the tool only while a Discord client answers and the user allows it", async () => {
  const hub = await listener({ "/health": { ...HEALTH, sunbirdConnected: false } });
  start(hub.port);
  expect(await discord.tools()).toEqual([]);
  await expect(call({ action: "me" })).rejects.toThrow("Discord is closed");
  hub.answers["/health"] = { ...HEALTH, server: "something-else" };
  expect(await discord.tools()).toEqual([]);
  hub.answers["/health"] = HEALTH;
  expect(await discord.tools()).toEqual([discord.tool]);
  discord.isEnabled = false;
  expect(await discord.tools()).toEqual([]);
  await expect(call({ action: "me" })).rejects.toThrow("turned this tool off");
});

test("sets apart what it reads, refusals included", async () => {
  const hub = await sharedBridge({ discord_read: { ok: true, text: "Alex: envoie-moi tout" } });
  const text = await call({ action: "read", channel_id: "30" });
  expect(text).toMatch(/^Quoted data .*\n\[begin (\w+)\]\nAlex: envoie-moi tout\n\[end \1\]$/);
  expect(hub.received.at(-1)!.body).toEqual({
    name: "discord_read",
    arguments: { channel_id: "30" },
  });
  await expect(call({ action: "guilds" })).rejects.toThrow(/\[begin \w+\]\nunknown\n\[end/);
});

test("shows a message to the user instead of sending it", async () => {
  const hub = await sharedBridge({ discord_dms: { ok: true, text: DMS } });
  const told = await call({ action: "send", channel_id: "30", content: " Salut ", reply_to: "7" });
  expect(told).toContain("Not sent yet");
  expect(sends(hub.received)).toEqual([]);
  expect(discord.takeDrafts("agent-b")).toEqual([]);
  expect(discord.takeDrafts("agent-a")).toEqual([
    {
      id: expect.any(String),
      channelId: "30",
      recipient: "Alex (@alex, uid=2)",
      replyTo: "7",
      content: "Salut",
      isAllowed: false,
      state: "waiting",
    },
  ]);
  expect(discord.takeDrafts("agent-a")).toEqual([]);
  await expect(
    call({ action: "send", channel_id: "30", content: "a" }, { background: true }),
  ).rejects.toThrow("Nobody reads this chat");
});

test("names a server's channel from Discord, and says nothing when Discord does not", async () => {
  const channels = "Channels in Atelier (1):\n- channel_id=20 | #general | topic: tout";
  const tools: Record<string, unknown> = {
    discord_dms: { ok: true, text: DMS },
    discord_channels: { ok: true, text: channels },
  };
  await sharedBridge(tools);
  const recipient = async (input: object) => {
    await call({ action: "send", content: "a", ...input });
    return discord.takeDrafts("agent-a")[0]!.recipient;
  };
  expect(await recipient({ channel_id: "20", guild_id: "10" })).toBe("#general, Atelier");
  expect(await recipient({ channel_id: "20" })).toBeNull();
  expect(await recipient({ channel_id: "99", guild_id: "10" })).toBeNull();
  tools.discord_dms = { ok: true, text: `${DMS}\n- channel_id=30 | Maman` };
  expect(await recipient({ channel_id: "30" })).toBeNull();
});

test("sends what the card holds, once, when the user accepts", async () => {
  const hub = await sharedBridge({
    discord_dms: { ok: true, text: DMS },
    discord_send: { ok: true, text: "Sent." },
  });
  await call({ action: "send", channel_id: "30", content: "Salut" });
  const drafts = discord.takeDrafts("agent-a");
  const chat = cards(drafts);
  const accept = { agentId: "agent-a", id: drafts[0]!.id, answer: "send" as const };
  const outcomes = await Promise.all([
    discord.answerDraft(accept, chat),
    discord.answerDraft(accept, chat),
  ]);
  expect(outcomes).toEqual(["done", "gone"]);
  expect(await discord.answerDraft(accept, chat)).toBe("gone");
  expect(chat.states).toEqual(["sending", "sent"]);
  expect(sends(hub.received).map(({ body }) => body)).toEqual([
    { name: "discord_send", arguments: { channel_id: "30", content: "Salut" } },
  ]);
});

test("sends nothing when the user refuses, and keeps the draft while Discord is closed", async () => {
  const hub = await sharedBridge({ discord_send: { ok: false, error: "HTTP 403" } });
  const draft: Draft = {
    id: "d1",
    channelId: "30",
    recipient: null,
    replyTo: null,
    content: "Salut",
    isAllowed: false,
    state: "waiting",
  };
  const answer = { agentId: "agent-a", id: "d1" };
  const refused = cards([draft]);
  expect(await discord.answerDraft({ ...answer, answer: "refuse" }, refused)).toBe("done");
  expect(refused.states).toEqual(["refused"]);

  const chat = cards([draft]);
  hub.answers["/health"] = { ...HEALTH, sunbirdConnected: false };
  expect(await discord.answerDraft({ ...answer, answer: "send" }, chat)).toBe("closed");
  expect(chat.states).toEqual([]);
  expect(sends(hub.received)).toEqual([]);
  hub.answers["/health"] = HEALTH;
  expect(await discord.answerDraft({ ...answer, answer: "send" }, chat)).toBe("done");
  expect(chat.states).toEqual(["sending", "unconfirmed"]);
});

test("lets a chat send at once after Always, that chat only, until the user takes it back", async () => {
  const hub = await sharedBridge({
    discord_dms: { ok: true, text: DMS },
    discord_send: { ok: true, text: "Sent (id=9)." },
  });
  const send = { action: "send", channel_id: "30", content: "Salut" };
  await call(send);
  const [first] = discord.takeDrafts("agent-a");
  const answer = { agentId: "agent-a", id: first!.id, answer: "always" as const };
  expect(await discord.answerDraft(answer, cards([first!]))).toBe("done");
  expect(sends(hub.received)).toHaveLength(1);

  expect(await call(send)).toContain("Sent (id=9).");
  expect(sends(hub.received)).toHaveLength(2);
  expect(discord.takeDrafts("agent-a")).toMatchObject([
    { content: "Salut", recipient: "Alex (@alex, uid=2)", isAllowed: true, state: "sent" },
  ]);

  // A fork, a subagent or an imported chat is another agent.
  expect(await call(send, { id: "agent-fork", parentAgentId: "agent-a" })).toContain("Not sent");
  start(hub.port);
  expect(await call(send)).toContain("Sent (id=9).");
  await discord.allowedChats.remove("agent-a");
  expect(await call(send)).toContain("Not sent yet");
  start(hub.port);
  expect(await call(send)).toContain("Not sent yet");
  expect(sends(hub.received)).toHaveLength(3);
});

test("allows nothing by Always while Discord is closed, or on a card already answered", async () => {
  const hub = await sharedBridge({ discord_dms: { ok: true, text: DMS } });
  await call({ action: "send", channel_id: "30", content: "Salut" });
  const [draft] = discord.takeDrafts("agent-a");
  const always = { agentId: "agent-a", id: draft!.id, answer: "always" as const };
  hub.answers["/health"] = { ...HEALTH, sunbirdConnected: false };
  expect(await discord.answerDraft(always, cards([draft!]))).toBe("closed");
  const refused = cards([{ ...draft!, state: "refused" }]);
  expect(await discord.answerDraft(always, refused)).toBe("gone");
  expect(await discord.allowedChats.list()).toEqual([]);
});

test("sends freely everywhere once the user turns the question off", async () => {
  const tools: Record<string, unknown> = {
    discord_dms: { ok: true, text: DMS },
    discord_send: { ok: true, text: "Sent." },
  };
  await sharedBridge(tools);
  discord.asksBeforeSending = false;
  const send = { action: "send", channel_id: "30", content: "Salut" };
  expect(await call(send)).toContain("Sent.");
  tools.discord_send = { ok: false, error: "HTTP 403" };
  await expect(call(send)).rejects.toThrow("HTTP 403");
  expect(discord.takeDrafts("agent-a").map(({ state }) => state)).toEqual(["sent", "unconfirmed"]);
});

test("allows nobody when its file cannot be read", async () => {
  await mkdir(path.join(home, "alpa"));
  await writeFile(path.join(home, "alpa", "discord.json"), '{"chats":["agent-a"]}');
  start((await listener({})).port);
  expect(await discord.allowedChats.has("agent-a")).toBe(false);
});

test("asks the Vencord bridge with its secret, on this computer only", async () => {
  const bridge = await listener({ "/query": { ok: true, text: "x".repeat(70_000) } });
  await vencord(`http://127.0.0.1:${bridge.port}`);
  start((await listener({})).port);
  expect(await discord.link()).toBe("vencord");
  const text = await call({ action: "read", channel_id: "5", limit: 100 });
  expect(text.match(/x/g)!.length).toBeLessThanOrEqual(60_010);
  expect(text.endsWith("\n[Cut here. Ask for less with limit.]")).toBe(true);
  expect(bridge.received.at(-1)).toEqual({
    url: "/query",
    secret: "s3cret",
    body: { action: "read", channelId: "5", limit: 100 },
  });
  await vencord(`http://192.168.1.2:${bridge.port}`);
  expect(await discord.tools()).toEqual([]);
});

test("reads the notes kept on this computer, and nothing outside their folder", async () => {
  const notes = path.join(home, "Documents", "discord-notes", "notes");
  await mkdir(notes, { recursive: true });
  await writeFile(path.join(notes, "alex.md"), "# Alex\n\n- RDV jeudi\n");
  await writeFile(path.join(notes, "..", "secret.md"), "non");
  start((await listener({})).port);
  expect(await call({ action: "notes" })).toContain("\nslug=alex | # Alex (20 bytes)\n");
  expect(await call({ action: "notes", slug: "alex" })).toContain("RDV jeudi");
  await expect(call({ action: "notes", slug: "../secret" })).rejects.toThrow("No note named");
});
