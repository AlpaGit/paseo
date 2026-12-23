// Which built version of our fork starts. `update.mjs` builds each one in a folder of its own and only
// names it here once it is checked, so the version in use is never written to.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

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

function writeRoot(file, root) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify({ root }, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

/** The version that starts next, null before the first update. */
export const currentVersion = (folder) => readRoot(path.join(folder, CURRENT));
export const setCurrentVersion = (folder, root) => writeRoot(path.join(folder, CURRENT), root);

/** The version whose daemon was last started on this data, which may still be at work. */
export const runningVersion = (home) => readRoot(path.join(home, RUNNING));
export const setRunningVersion = (home, root) => writeRoot(path.join(home, RUNNING), root);
