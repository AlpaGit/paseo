import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnProcess } from "@getpaseo/plugin/server";
import { z } from "zod";
import { passingCause } from "../accounts/failures.js";
import { GOOGLE_TOKEN } from "../accounts/gemini-home.js";
import { parseReset } from "../accounts/limits.js";
import { joinLogins } from "../accounts/linked-login.js";
import { clip, isAboutContent, type ImageRequest, type Outcome, type Size } from "./outcome.js";
import { end, isTooLong, LineRpc, within } from "./rpc.js";

/**
 * An image made by a Google account, through the `generate_image` tool of its Antigravity CLI: one
 * short session that is cut as soon as the image is there. It runs in a Gemini folder of its own,
 * where only the account's sign-in is: none of the user's MCP servers start for an image, and
 * nothing of the session stays. Checked with agy 1.6.2 against a fake Google.
 */

export interface GoogleLaunch {
  command: readonly [string, ...string[]];
  env: NodeJS.ProcessEnv;
  /** The Gemini folder of the account. */
  folder: string;
}

const OPEN_MS = 60_000;
const IMAGE_MS = 300_000;
/** A folder a stop left behind is older than any image takes. */
const STALE_MS = 15 * 60_000;
const PREFIX = ".paseo-image-";
const APP = path.dirname(GOOGLE_TOKEN);

const INSTRUCTIONS =
  "In this session you make one image with your generate_image tool, and nothing else. The request gives a description, sometimes an AspectRatio, and sometimes ImagePaths. Call generate_image once, right away, without asking anything and without any other tool: Prompt is the description word for word, ImageName is two or three words, AspectRatio and ImagePaths are as given; without an AspectRatio, choose the one that suits the description. Once the tool answers, reply with one word: done. If it fails, do not try again: reply with its error message, word for word.";

/** The tool takes a shape, never a size in pixels. */
const SHAPES: Record<Size, string | null> = {
  auto: null,
  "1024x1024": "1:1",
  "1536x1024": "3:2",
  "1024x1536": "2:3",
};

function words({ prompt, size, start }: ImageRequest): string {
  const shape = SHAPES[size];
  return [
    `Description:\n${prompt.trim()}`,
    ...(shape ? [`AspectRatio: ${shape}`] : []),
    ...(start.length > 0
      ? [`ImagePaths:\n${start.map(({ file }) => `- ${file}`).join("\n")}`]
      : []),
  ].join("\n\n");
}

const sessionSchema = z.object({
  sessionId: z.string(),
  models: z.object({ availableModels: z.array(z.object({ modelId: z.string() })) }).optional(),
});
const updateSchema = z.object({
  update: z.discriminatedUnion("sessionUpdate", [
    z.object({
      sessionUpdate: z.enum(["tool_call", "tool_call_update"]),
      name: z.literal("generate_image"),
      status: z.string(),
      rawOutput: z.unknown().optional(),
    }),
    z.object({
      sessionUpdate: z.literal("agent_message_chunk"),
      content: z.object({ text: z.string() }),
    }),
  ]),
});

/** The lightest model the account lists: the session only calls the tool. */
function pickModel({ models }: z.infer<typeof sessionSchema>): string | undefined {
  const ids = models?.availableModels.map(({ modelId }) => modelId) ?? [];
  return ids.find((id) => /flash-?lite/.test(id)) ?? ids.find((id) => id.includes("flash"));
}

/** Asks an account's agy for one image. Rejects only when `signal` stops it. */
export async function makeGoogleImage(
  launch: GoogleLaunch,
  request: ImageRequest,
  signal: AbortSignal,
): Promise<Outcome> {
  let child: ChildProcessWithoutNullStreams | null = null;
  let folder: string | null = null;
  try {
    signal.throwIfAborted();
    folder = await makeFolder(launch.folder);
    const [command, ...prefix] = launch.command;
    const cwd = path.join(folder, "work");
    await mkdir(cwd);
    child = spawnProcess(command, [...prefix, "--gemini_dir", folder, "acp"], {
      cwd,
      env: {
        ...launch.env,
        ANTIGRAVITY_HOME: path.join(folder, APP),
        // Signed out, it fails instead of opening a browser.
        AGY_CLI_NONINTERACTIVE_HEADLESS: "1",
        // It updates itself in the sessions that last.
        AGY_CLI_DISABLE_AUTO_UPDATE: "1",
      },
      stdio: "pipe",
    });
    const server = new LineRpc(child, "agy");
    const sessionId = await within(OPEN_MS, signal, openSession(server, cwd));
    const artifacts = path.join(folder, APP, "brain", sessionId);
    return await within(IMAGE_MS, signal, runTurn(server, sessionId, artifacts, request));
  } catch (error) {
    signal.throwIfAborted();
    return failure(error instanceof Error ? error.message : String(error));
  } finally {
    if (child) await end(child);
    if (folder) await letGo(folder, launch.folder);
  }
}

/**
 * A Gemini folder with the account's sign-in and nothing else. Linked, the token never leaves the
 * account's folder. The CLI's own login may be in the system's credential store instead, which agy
 * reads from any folder.
 */
async function makeFolder(account: string): Promise<string> {
  const token = path.join(account, GOOGLE_TOKEN);
  if (!(await stat(token).catch(() => null))) return mkdtemp(path.join(tmpdir(), PREFIX));
  await removeStale(account);
  const folder = await mkdtemp(path.join(account, PREFIX));
  const own = path.join(folder, GOOGLE_TOKEN);
  await mkdir(path.dirname(own), { recursive: true });
  await joinLogins(own, token);
  return folder;
}

/** A login agy wrote anew during the image is the account's from now on. */
async function letGo(folder: string, account: string): Promise<void> {
  const token = path.join(account, GOOGLE_TOKEN);
  // Gone meanwhile, the account was signed out, or it had none to begin with.
  if (await stat(token).catch(() => null))
    await joinLogins(token, path.join(folder, GOOGLE_TOKEN)).catch((error: unknown) =>
      console.warn("[images] a renewed login of agy was not kept", error),
    );
  await remove(folder);
}

async function removeStale(account: string): Promise<void> {
  for (const name of await readdir(account)) {
    if (!name.startsWith(PREFIX)) continue;
    const folder = path.join(account, name);
    const made = (await stat(folder).catch(() => null))?.birthtimeMs;
    if (made !== undefined && Date.now() - made > STALE_MS) await remove(folder);
  }
}

async function remove(folder: string): Promise<void> {
  await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
    (error: unknown) => console.warn("[images] a temporary folder of agy stays", error),
  );
}

async function openSession(server: LineRpc, cwd: string): Promise<string> {
  await server.ask("initialize", {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: "paseo-alpa", title: "Paseo", version: "1" },
  });
  const session = sessionSchema.parse(
    await server.ask("session/new", {
      cwd,
      mcpServers: [],
      _meta: { antigravity: { systemPrompt: { append: INSTRUCTIONS } } },
    }),
  );
  const { sessionId } = session;
  const model = pickModel(session);
  if (model)
    await server.ask("session/set_config_option", { sessionId, configId: "model", value: model });
  return sessionId;
}

function runTurn(
  server: LineRpc,
  sessionId: string,
  artifacts: string,
  request: ImageRequest,
): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    let said = "";
    let problem = "";
    server.onClose = reject;
    server.onNotice = (method, params) => {
      const update = method === "session/update" && updateSchema.safeParse(params).data?.update;
      if (!update) return;
      if (update.sessionUpdate === "agent_message_chunk") {
        said += update.content.text;
      } else if (update.status === "completed") {
        resolve(readImage(artifacts));
        // What the turn would do next only costs usage.
        server.send({ method: "session/cancel", params: { sessionId } });
      } else if (update.status === "failed") {
        // The turn goes on: a call with a wrong argument may be made again.
        problem = String(update.rawOutput);
      }
    };
    server
      .ask("session/prompt", { sessionId, prompt: [{ type: "text", text: words(request) }] })
      .then(() => resolve(problem ? failure(problem) : withoutImage(said)), reject);
  });
}

/** agy says that the image is made, not where: beside what it keeps of the session. */
async function readImage(artifacts: string): Promise<Outcome> {
  const names = await readdir(artifacts).catch(() => []);
  const name = names.find((candidate) => /\.(?:png|jpe?g|webp)$/i.test(candidate));
  if (!name) return { kind: "unable", why: "agy kept the image where it cannot be read" };
  return { kind: "made", bytes: await readFile(path.join(artifacts, name)) };
}

/** The turn ended without the tool. agy writes a failure of its own as a reply, after a sign. */
function withoutImage(said: string): Outcome {
  const text = said.trim();
  if (text.startsWith("⚠")) return failure(text.replace(/^⚠\ufe0f?\s*/, ""));
  const why = clip(text);
  return isAboutContent(why)
    ? { kind: "refused", why }
    : { kind: "unable", why: `agy made no image: ${why}` };
}

function failure(message: string): Outcome {
  // agy drops Google's reason, whichever it is.
  if (/no image generated in response/i.test(message))
    return {
      kind: "refused",
      why: "Google returned no image and agy does not say why; it is most often its content rules.",
    };
  const until = parseReset(message, Date.now());
  if (until !== null || /exhausted your (?:quota|capacity)/i.test(message))
    return { kind: "limit", until };
  const why = clip(message);
  if (isAboutContent(why)) return { kind: "refused", why };
  const passes = passingCause({ message }) !== null && !isTooLong(message);
  return { kind: passes ? "passing" : "unable", why };
}
