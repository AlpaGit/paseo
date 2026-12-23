import { mkdir, rm, stat } from "node:fs/promises";
import { watch } from "node:fs";
import path from "node:path";
import { writeWhole } from "../write-file.js";

const SCRIPT = "give-back.mjs";
/** Asked for by its presence, in `alpa/`. */
const ASKED = "give-back";

/**
 * What a1pa runs when it is asked for its work back from its own command line: it has nothing of
 * this plugin, and works while the daemon does not. Its exit codes are a1pa's (`moving.rs`): 0 once
 * a1pa has its work again, 3 when Paseo does not run, with what is known of the work done here.
 */
const WAIT_MS = 15 * 60_000;
const TEXT = `// Written by Paseo's plugin alpa: a1pa runs it to have its work back. See FORK.md, "switch".
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const WAIT_MS = ${WAIT_MS};
const folder = import.meta.dirname;
const mark = path.join(process.argv[2], "moved.json");

function isRunning() {
  try {
    const { pid } = JSON.parse(readFileSync(path.join(folder, "..", "paseo.pid"), "utf8"));
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Another user's process, or a lock that does not read: not a proof.
    return !["ENOENT", "ESRCH"].includes(error.code);
  }
}

if (isRunning()) {
  writeFileSync(path.join(folder, "${ASKED}"), "");
  const end = Date.now() + WAIT_MS;
  while (existsSync(mark) && Date.now() < end) await new Promise((next) => setTimeout(next, 200));
  process.exit(existsSync(mark) ? 1 : 0);
}
const { id, work, sent } = JSON.parse(readFileSync(path.join(folder, "switch.json"), "utf8"));
const wentOn = work.filter(({ agentId }) => sent.includes(agentId)).map(({ chatId }) => chatId);
process.stdout.write(JSON.stringify({ id, went_on: wentOn }), () => process.exit(3));
`;

/** The program that asks this app for the work, as a1pa keeps it; `data` is a1pa's folder. */
export async function writeAskBack(home: string, data: string): Promise<string[]> {
  const script = path.join(home, "alpa", SCRIPT);
  await writeWhole(script, TEXT);
  return [process.execPath, script, data];
}

/** Calls `onAsked` when a1pa's command line asks for the work: nothing runs until then. */
export async function followAskBack(home: string, onAsked: () => void): Promise<() => void> {
  const folder = path.join(home, "alpa");
  const file = path.join(folder, ASKED);
  await mkdir(folder, { recursive: true });
  let isAsked = false;
  const look = async () => {
    const asked = await stat(file).catch(() => null);
    if (!asked || isAsked) return;
    // Before the daemon stopped, by one who may have given up since.
    const isWaitedFor = Date.now() - asked.mtimeMs < WAIT_MS;
    isAsked = isWaitedFor;
    await rm(file, { force: true });
    if (!isWaitedFor) return;
    watcher.close();
    onAsked();
  };
  const watcher = watch(folder, { persistent: false }, (_event, name) => {
    if (name === ASKED) void look();
  });
  watcher.on("error", (error) => console.warn("[switch] a1pa cannot ask for its work", error));
  await look();
  return () => watcher.close();
}
