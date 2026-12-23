// Which built version of our fork starts. `update.mjs` builds each one in a folder of its own and only
// names it here once it is checked, so the version in use is never written to.
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Beside the repository: a worktree inside it would be searched and watched with it. */
export function versionsFolder(root, env = process.env) {
  if (env.ALPA_VERSIONS) return path.resolve(env.ALPA_VERSIONS);
  const parent = path.dirname(root);
  // A version is itself in that folder.
  return existsSync(path.join(parent, CURRENT)) ? parent : path.join(parent, "paseo-versions");
}

const CURRENT = "current.json";
const RUNNING = "alpa-running.json";

function readRoot(file) {
  if (!existsSync(file)) return null;
  const { root } = JSON.parse(readFileSync(file, "utf8"));
  return existsSync(path.join(root, "scripts/alpa/start.mjs")) ? root : null;
}

function writeRoot(file, root, more = {}) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify({ root, ...more }, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

/** The version that starts next, null before the first update. */
export const currentVersion = (folder) => readRoot(path.join(folder, CURRENT));
export const setCurrentVersion = (folder, root) => writeRoot(path.join(folder, CURRENT), root);

/** The version whose daemon was last started on this data, which may still be at work. */
export const runningVersion = (home) => readRoot(path.join(home, RUNNING));
const setRunningVersion = (home, root, start) => writeRoot(path.join(home, RUNNING), root, start);

const SHOW = "alpa-show.mjs";
/** The program that shows this app whatever its version, for others to keep. */
export const showProgram = (home) => path.join(home, SHOW);

// A version can convert the data, and the one before it then refuses to start on it. So the first start
// of another version keeps what the last one left, in a folder beside the data named after that version.
/** Data that names no version comes from the repository's own build, before there were any others. */
const FIRST = "paseo";
const keptFolder = (home) => `${home}-kept`;
const keptData = (home, root) => path.join(keptFolder(home), path.basename(root));

/** Not kept: what is ours to convert, what is made again, and what is too big to copy. */
const NOT_KEPT = new Set(
  "alpa desktop models paseo.pid run runtime terminal-worker worktrees"
    .split(" ")
    .concat(RUNNING, SHOW),
);
const dataEntries = (folder) =>
  readdirSync(folder).filter((name) => !NOT_KEPT.has(name) && !name.endsWith(".log"));

function keepData(home, root) {
  const kept = keptData(home, root);
  const making = `${kept}.tmp`;
  rmSync(making, { recursive: true, force: true });
  mkdirSync(making, { recursive: true });
  for (const name of dataEntries(home))
    cpSync(path.join(home, name), path.join(making, name), { recursive: true });
  rmSync(kept, { recursive: true, force: true });
  renameSync(making, kept);
  // The two last are enough to go back and to change one's mind.
  const folder = keptFolder(home);
  const age = (name) => statSync(path.join(folder, name)).mtimeMs;
  const others = readdirSync(folder).filter((name) => name !== path.basename(kept));
  for (const name of others.sort((a, b) => age(b) - age(a)).slice(1))
    rmSync(path.join(folder, name), { recursive: true, force: true });
  return kept;
}

/**
 * Before the daemon of `root` starts: names it as the one at work, and keeps the data another version
 * left. `launcher` is what the user starts, and `port` where it listens.
 */
export function takeData({ home, root, launcher, port, log }) {
  const last = runningVersion(home);
  const used = ["paseo.db", "agents"].some((name) => existsSync(path.join(home, name)));
  if (used && (!last || path.resolve(last) !== path.resolve(root))) {
    log("Another version starts: keeping a copy of the data first...");
    log(`Kept in ${keepData(home, last ?? FIRST)}`);
  }
  setRunningVersion(home, root, { launcher, port });
  copyFileSync(fileURLToPath(new URL("show.mjs", import.meta.url)), showProgram(home));
}

/** Puts back the data as `root` left it, null when none is kept. What is there now is kept too. */
export function restoreData({ home, root }) {
  const kept = keptData(home, root);
  if (!existsSync(kept)) return null;
  const last = runningVersion(home);
  if (last && path.basename(last) !== path.basename(root)) keepData(home, last);
  for (const name of dataEntries(home))
    rmSync(path.join(home, name), { recursive: true, force: true });
  for (const name of readdirSync(kept))
    cpSync(path.join(kept, name), path.join(home, name), { recursive: true });
  const { launcher, port } = JSON.parse(readFileSync(path.join(home, RUNNING), "utf8"));
  setRunningVersion(home, root, { launcher, port });
  return kept;
}
