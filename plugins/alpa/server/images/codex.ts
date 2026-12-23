import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, readFile, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnProcess } from "@getpaseo/plugin/server";
import { z } from "zod";
import { clip, isAboutContent, type ImageRequest, type Outcome, type Size } from "./outcome.js";
import { end, isTooLong, LineRpc, within } from "./rpc.js";

/**
 * An image made by a ChatGPT account, through Codex's own image tool: the only way that needs no
 * API key. One short turn of `codex app-server`, on a session that keeps nothing, with its other
 * tools off, cut as soon as the image is there: what follows would only cost usage. As in a1pa,
 * which read it in Codex 0.166 and tried it with a real account.
 */

export interface CodexLaunch {
  command: readonly [string, ...string[]];
  env: NodeJS.ProcessEnv;
  /** Where this login's Codex keeps what it makes. */
  home: string;
}

const OPEN_MS = 60_000;
const IMAGE_MS = 300_000;

const INSTRUCTIONS =
  "You make images with the image generation tool, and nothing else. Each request gives a description, sometimes a shape, and sometimes images to start from. Call the image generation tool once, right away, without asking anything and without doing anything else: its prompt is the description word for word, followed by the shape when one is given; when images to start from are listed, pass their paths as referenced_image_paths. Set transparent_background only when the request says so. Once the tool answers, reply with one word: done. If it fails, reply with its error message, word for word.";

/** Its other tools. A version that does not know a name leaves it alone. */
const OFF = [
  "shell_tool",
  "unified_exec",
  "apps",
  "plugins",
  "multi_agent",
  "multi_agent_v2",
  "browser_use",
  "browser_use_external",
  "computer_use",
  "in_app_browser",
  "goals",
  "hooks",
  "skill_search",
  "sleep_tool",
  "tool_suggest",
  "view_image",
  "memories",
  "standalone_web_search",
  "request_permissions_tool",
];
const ARGS = [
  "app-server",
  ...[
    // Most models reach a tool only through the code mode.
    "features.image_generation=true",
    "features.code_mode_host=true",
    ...OFF.map((name) => `features.${name}=false`),
    // The account's subscription, whatever provider its configuration names.
    'model_provider="openai"',
    'approval_policy="never"',
    'sandbox_mode="read-only"',
    'web_search="disabled"',
    "project_doc_max_bytes=0",
    "notify=[]",
    // Words for a coding session, which this one is not.
    "include_permissions_instructions=false",
    "include_apps_instructions=false",
    "include_collaboration_mode_instructions=false",
    "include_environment_context=false",
    "skills.include_instructions=false",
    "mcp_servers={}",
  ].flatMap((setting) => ["-c", setting]),
];

const SHAPES: Record<Size, string | null> = {
  auto: null,
  "1024x1024": "square, 1024x1024",
  "1536x1024": "landscape, 3:2, 1536x1024",
  "1024x1536": "portrait, 2:3, 1024x1536",
};

/** Codex's tool takes no size: the shape is said in words. */
function words({ prompt, size, start, transparent }: ImageRequest): string {
  const shape = SHAPES[size];
  return [
    `Description:\n${prompt.trim()}`,
    ...(shape ? [`Shape: ${shape}.`] : []),
    ...(transparent ? ["The background is transparent."] : []),
    ...(start.length > 0
      ? [`Images to start from:\n${start.map(({ file }) => `- ${file}`).join("\n")}`]
      : []),
  ].join("\n\n");
}

const modelsSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      isDefault: z.boolean().optional(),
      supportedReasoningEfforts: z.array(z.object({ reasoningEffort: z.string() })).optional(),
    }),
  ),
});
const threadSchema = z.object({ thread: z.object({ id: z.string() }) });
const turnSchema = z.object({ turn: z.object({ id: z.string() }) });
const itemSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("imageGeneration"),
    status: z.string(),
    savedPath: z.string().nullish(),
    result: z.string().nullish(),
    failure: z.object({ type: z.string(), resetsAt: z.number().nullish() }).nullish(),
  }),
  z.object({ type: z.literal("agentMessage"), text: z.string() }),
]);
type ImageItem = Extract<z.infer<typeof itemSchema>, { type: "imageGeneration" }>;
const endSchema = z.object({
  turn: z.object({
    status: z.string(),
    error: z.object({ message: z.string(), codexErrorInfo: z.unknown() }).nullish(),
  }),
});

/** The lightest model the account lists: the turn only calls the tool. */
function pickModel(answer: unknown): { model?: string; effort?: string } {
  const models = modelsSchema.safeParse(answer).data?.data ?? [];
  const light =
    models.find(({ id }) => /(?:^|-)(?:luna|mini|nano)(?:-|$)/.test(id)) ??
    models.find(({ isDefault }) => isDefault) ??
    models[0];
  if (!light) return {};
  const low = light.supportedReasoningEfforts?.some(
    ({ reasoningEffort }) => reasoningEffort === "low",
  );
  return { model: light.id, ...(low ? { effort: "low" } : {}) };
}

/** Asks an account's Codex for one image. Rejects only when `signal` stops it. */
export async function makeCodexImage(
  launch: CodexLaunch,
  request: ImageRequest,
  signal: AbortSignal,
): Promise<Outcome> {
  const scratch = await mkdtemp(path.join(tmpdir(), "paseo-image-"));
  let child: ChildProcessWithoutNullStreams | null = null;
  let threadId: string | null = null;
  try {
    signal.throwIfAborted();
    const [command, ...prefix] = launch.command;
    child = spawnProcess(command, [...prefix, ...ARGS], {
      cwd: scratch,
      env: launch.env,
      stdio: "pipe",
    });
    const server = new LineRpc(child, "Codex");
    const opened = await within(OPEN_MS, signal, openThread(server, scratch));
    threadId = opened.threadId;
    return await within(IMAGE_MS, signal, runTurn(server, opened, request));
  } catch (error) {
    signal.throwIfAborted();
    return failure(error instanceof Error ? error.message : String(error), null);
  } finally {
    if (child) await end(child);
    if (threadId) await removeKept(launch.home, threadId);
    await rm(scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
}

interface Opened {
  threadId: string;
  model?: string;
  effort?: string;
}

async function openThread(server: LineRpc, cwd: string): Promise<Opened> {
  await server.ask("initialize", {
    clientInfo: { name: "paseo-alpa", title: "Paseo", version: "1" },
    capabilities: { experimentalApi: true },
  });
  server.send({ method: "initialized" });
  const { model, effort } = pickModel(await server.ask("model/list", {}));
  const started = await server.ask("thread/start", {
    cwd,
    ...(model ? { model } : {}),
    baseInstructions: INSTRUCTIONS,
    ephemeral: true,
    approvalPolicy: "never",
    sandbox: "read-only",
  });
  return { threadId: threadSchema.parse(started).thread.id, model, effort };
}

function runTurn(server: LineRpc, opened: Opened, request: ImageRequest): Promise<Outcome> {
  const { threadId, model, effort } = opened;
  return new Promise((resolve, reject) => {
    const said: string[] = [];
    let failed = false;
    let lastError = "";
    server.onClose = reject;
    server.onNotice = (method, params) => {
      if (method === "item/completed") {
        const { item: ended, turnId } = params as { item?: unknown; turnId?: string };
        const item = itemSchema.safeParse(ended).data;
        if (item?.type === "agentMessage") said.push(item.text);
        if (item?.type !== "imageGeneration") return;
        const outcome = readItem(item);
        // What the turn would do next only costs usage.
        if (outcome) {
          resolve(outcome);
          server.ask("turn/interrupt", { threadId, turnId }).catch(() => undefined);
        }
        // The model's next words say why.
        else failed = true;
      } else if (method === "error") {
        const { willRetry, error } = params as { willRetry?: boolean; error?: Error };
        if (!willRetry) lastError = error?.message ?? "";
      } else if (method === "turn/completed") {
        const { turn } = endSchema.parse(params);
        if (turn.status === "completed") resolve(withoutImage(said.join("\n").trim(), failed));
        else resolve(failure(turn.error?.message || lastError, turn.error?.codexErrorInfo));
      }
    };
    server
      .ask("turn/start", {
        threadId,
        input: [{ type: "text", text: words(request), text_elements: [] }],
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        // The account's own configuration may set a faster tier, which costs more.
        serviceTier: "default",
      })
      .then((answer) => turnSchema.parse(answer), reject);
  });
}

/** The image an item holds, a limit, or null for a failure it does not explain. */
function readItem(item: ImageItem): Outcome | Promise<Outcome> | null {
  const { status, savedPath, result, failure: cause } = item;
  if (status === "completed") return readImage(savedPath ?? null, result ?? null);
  if (cause?.type !== "usageLimitExceeded") return null;
  return { kind: "limit", until: cause.resetsAt ? cause.resetsAt * 1000 : null };
}

async function readImage(file: string | null, inline: string | null): Promise<Outcome> {
  const saved = file ? await readFile(file).catch(() => null) : null;
  if (saved) return { kind: "made", bytes: saved };
  if (inline) return { kind: "made", bytes: Buffer.from(inline, "base64") };
  // Asking again would pay for one more image for nothing.
  return { kind: "unable", why: "Codex kept the image where it cannot be read" };
}

function withoutImage(said: string, failed: boolean): Outcome {
  const why = clip(said);
  if (isAboutContent(why)) return { kind: "refused", why };
  return failed
    ? { kind: "passing", why: `Codex's image tool failed: ${why}` }
    : { kind: "unable", why: `Codex made no image: ${why}` };
}

function failure(message: string, info: unknown): Outcome {
  const why = clip(message);
  if (isAboutContent(why)) return { kind: "refused", why };
  const tag = typeof info === "string" ? info : Object.keys(info ?? {})[0];
  if (/usagelimit/i.test(tag ?? "") || /usage limit|rate limit/i.test(why))
    return { kind: "limit", until: null };
  // Signed out, no Codex on this computer, or one that would keep the user waiting as long again.
  if (
    /unauthorized/i.test(tag ?? "") ||
    /\b401\b|sign(?:ed)? ?in|log ?in|ENOENT/i.test(why) ||
    isTooLong(why)
  )
    return { kind: "unable", why };
  return { kind: "passing", why };
}

/** Codex names a session's folder by its id; what it holds is ours. */
async function removeKept(home: string, threadId: string): Promise<void> {
  const all = path.join(home, "generated_images");
  const own = path.join(all, threadId.replace(/[^A-Za-z0-9_-]/g, "_"));
  await rm(own, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  // Only once empty: the user's own images stay.
  await rmdir(all).catch(() => undefined);
}
