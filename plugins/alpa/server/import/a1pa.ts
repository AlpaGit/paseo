import { spawn } from "node:child_process";
import { access, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { headerSchema, type Header } from "./format.js";

export class A1paMissingError extends Error {
  constructor() {
    super("a1pa is not on this computer");
    this.name = "A1paMissingError";
  }
}

/** An a1pa that has no `export-all`, or writes a version of it this plugin does not read. */
export class A1paOutdatedError extends Error {
  constructor() {
    super("This a1pa cannot export its conversations yet");
    this.name = "A1paOutdatedError";
  }
}

const PROGRAM = process.platform === "win32" ? "a1pa-tui.exe" : "a1pa-tui";
/** What `a1pa-tui` answers to a command it does not know. */
const UNKNOWN_COMMAND = 2;

/** `ALPA_A1PA` names it; else where a1pa installs itself, else on the PATH. */
export async function findA1pa(env: NodeJS.ProcessEnv): Promise<string> {
  const folders = (env.PATH ?? env.Path ?? "").split(path.delimiter).filter(Boolean);
  const candidates = [
    ...(env.ALPA_A1PA ? [env.ALPA_A1PA] : []),
    ...(env.LOCALAPPDATA ? [path.join(env.LOCALAPPDATA, "Programs", "a1pa", PROGRAM)] : []),
    ...(process.platform === "darwin" ? [`/Applications/a1pa.app/Contents/MacOS/${PROGRAM}`] : []),
    ...folders.map((folder) => path.join(folder, PROGRAM)),
  ];
  for (const candidate of candidates) {
    const found = await access(candidate).then(
      () => true,
      () => false,
    );
    if (found) return candidate;
  }
  throw new A1paMissingError();
}

export interface ExportRequest {
  folder: string;
  /** Whose messages to write; none for the header alone. */
  chats: readonly string[];
  signal: AbortSignal;
}

/** Has a1pa write what it holds to `folder`. It only reads its data, and may be running. */
export async function exportFromA1pa(
  env: NodeJS.ProcessEnv,
  { folder, chats, signal }: ExportRequest,
): Promise<Header> {
  const program = await findA1pa(env);
  const which = chats.length === 0 ? ["--header-only"] : chats.flatMap((id) => ["-c", id]);
  const file = path.join(folder, "export.json");
  // An export that fails must not be read as the one before it.
  await rm(file, { force: true });
  // An agent's own a1pa conversation would make the command that agent's.
  const { A1PA_CONVERSATION: _, ...clean } = env;
  // a1pa finds its data under the user's home, which a daemon on a throwaway one does not have.
  const own = env.ALPA_CLI_HOME;
  const child = spawn(program, ["export-all", folder, ...which, "--json"], {
    env: own ? { ...clean, HOME: own, USERPROFILE: own } : clean,
    signal,
    windowsHide: true,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let said = "";
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    said = (said + text).slice(-2_000);
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  if (code === UNKNOWN_COMMAND) throw new A1paOutdatedError();
  let read: unknown;
  try {
    read = JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    throw new Error(said.trim() || `a1pa's export failed (${code})`, { cause: error });
  }
  const header = headerSchema.safeParse(read);
  if (!header.success) {
    const { version } = read as { version?: unknown };
    if (typeof version === "number" && version !== 1) throw new A1paOutdatedError();
    throw new Error("a1pa's export does not read", { cause: header.error });
  }
  return header.data;
}
