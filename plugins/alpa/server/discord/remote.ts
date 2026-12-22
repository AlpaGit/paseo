import { readFile } from "node:fs/promises";
import { connect } from "node:net";
import path from "node:path";
import { z } from "zod";
import { pluginPayload, type BridgeQuery } from "./query.js";
import { CALL_TIMEOUT_MS, DiscordError, MAX_BODY_BYTES, replySchema, replyText } from "./reply.js";

/** An agent that opens waits for this at most. */
const PROBE_TIMEOUT_MS = 250;

/**
 * A bridge that listens on this computer, whichever app it serves. Neither kind can prove that it is
 * the real one: a program of this computer that takes its place sees what is asked and answers what
 * it likes. See FORK.md.
 */
export interface RemoteBridge {
  ask(query: BridgeQuery, signal: AbortSignal): Promise<string>;
}

async function boundedText(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new DiscordError("The Discord bridge answered too much.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function post(input: {
  port: number;
  path: string;
  headers?: Record<string, string>;
  body: object;
  signal: AbortSignal;
}): Promise<string> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(`http://127.0.0.1:${input.port}${input.path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...input.headers },
      body: JSON.stringify(input.body),
      redirect: "error",
      signal: AbortSignal.any([input.signal, AbortSignal.timeout(CALL_TIMEOUT_MS)]),
    });
    text = await boundedText(response);
  } catch (error) {
    input.signal.throwIfAborted();
    if (error instanceof DiscordError) throw error;
    throw new DiscordError("The Discord bridge stopped answering. Is Discord still open?");
  }
  if (!response.ok) throw new DiscordError(`The Discord bridge refused: HTTP ${response.status}.`);
  const reply = replySchema.safeParse(JSON.parse(text));
  if (!reply.success) throw new DiscordError("The Discord bridge gave an answer of another kind.");
  return replyText(reply.data);
}

const healthSchema = z.object({
  server: z.literal("discord-phoenix-mcp"),
  sunbirdConnected: z.literal(true),
});

/**
 * The hub of discord-phoenix-mcp, made to be shared: any number of apps ask it, and it alone talks
 * to the Discord plugin. Null unless it runs and Discord is open.
 */
export async function findSharedBridge(port: number): Promise<RemoteBridge | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, {
      redirect: "error",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    healthSchema.parse(JSON.parse(await boundedText(response)));
  } catch {
    // Not running, not this hub, or Discord closed: all the same to an agent.
    return null;
  }
  return {
    ask: ({ action, ...fields }, signal) =>
      post({ port, path: "/tool", body: { name: `discord_${action}`, arguments: fields }, signal }),
  };
}

const vencordSchema = z.object({
  url: z
    .string()
    .regex(/^http:\/\/127\.0\.0\.1:\d{1,5}\/?$/)
    .transform((url) => Number(new URL(url).port)),
  secret: z.string().min(1),
});

function accepts(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ port, host: "127.0.0.1" });
    const settle = (isOpen: boolean) => {
      socket.destroy();
      resolve(isOpen);
    };
    socket.setTimeout(PROBE_TIMEOUT_MS, () => settle(false));
    socket.once("connect", () => settle(true));
    socket.once("error", () => settle(false));
  });
}

/** The Vencord plugin's bridge, which says where it listens in a file it leaves behind on a crash. */
export async function findVencordBridge(folder: string): Promise<RemoteBridge | null> {
  let bridge: z.output<typeof vencordSchema>;
  try {
    bridge = vencordSchema.parse(
      JSON.parse(await readFile(path.join(folder, "bridge.json"), "utf8")),
    );
  } catch {
    return null;
  }
  const { url: port, secret } = bridge;
  if (port === 0 || !(await accepts(port))) return null;
  return {
    ask: (query, signal) =>
      post({
        port,
        path: "/query",
        headers: { "X-Bridge-Secret": secret },
        body: pluginPayload(query),
        signal,
      }),
  };
}
