// Brings our fork up to date with Paseo's `main`, then names the result as the version to start:
//   node scripts/alpa/update.mjs              the newest commit of `main` whose CI is green
//   node scripts/alpa/update.mjs --to <ref>   this commit of Paseo instead
//   node scripts/alpa/update.mjs --local      our branch as it is committed, nothing merged
//   node scripts/alpa/update.mjs --continue   the version a conflict or a red check stopped, once
//                                             the repair is committed in its folder
//   node scripts/alpa/update.mjs --back       the version before this one; with --data, its data as it
//                                             left them too, for when it cannot read what they became
// Everything happens in a new folder. The branch and the version to start change last, together, and
// only for a version that was built and checked. The daemon at work goes on: the next start changes.
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  currentVersion,
  restoreData,
  runningVersion,
  setCurrentVersion,
  versionsFolder,
} from "./versions.mjs";

const CI_RUNS =
  "https://api.github.com/repos/getpaseo/paseo/actions/workflows/ci.yml/runs?branch=main&event=push&status=success&per_page=1";

/** Something the reader has to do: said without a stack. */
export class Stop extends Error {}

function git(cwd, ...args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function succeeds(cwd, ...args) {
  return spawnSync("git", args, { cwd, windowsHide: true, stdio: "ignore" }).status === 0;
}

const short = (commit) => commit.slice(0, 9);

/** Our branch: the one checked out in the folder we work in, where this runs from. */
function branchOf(repo) {
  const branch = git(repo, "branch", "--show-current");
  if (!branch || branch === "main")
    throw new Stop(`${repo} is not on our branch. Run this from the folder we work in.`);
  return branch;
}

/** Paseo's own typecheck installs this example, and npm rewrites both files each time. */
const REWRITTEN = ["package.json", "package-lock.json"].map(
  (name) => `plugin-examples/markdown-panel/${name}`,
);
const uncommitted = (folder) =>
  git(
    folder,
    "status",
    "--porcelain",
    "--untracked-files=no",
    "--",
    ".",
    ...REWRITTEN.map((file) => `:(exclude)${file}`),
  );

/** Moving the branch rewrites the files of its folder: work that is not committed there would be lost. */
function requireCommitted(repo) {
  const changed = uncommitted(repo);
  if (changed) throw new Stop(`Work is not committed in ${repo}. Commit it first:\n${changed}`);
}

function moveBranch(repo, { from, to }) {
  const now = git(repo, "rev-parse", "HEAD");
  // Already there when a stop came between the branch and the version.
  if (now === to) return;
  requireCommitted(repo);
  if (now !== from)
    throw new Stop(
      `${branchOf(repo)} moved meanwhile. Start again: the new commits are not in this version.`,
    );
  const rewritten = git(repo, "diff", "--name-only", "HEAD", "--", ...REWRITTEN);
  if (rewritten) git(repo, "checkout", "HEAD", "--", ...rewritten.split("\n"));
  git(repo, "merge", "--ff-only", to);
}

/** What an unfinished version is for: enough to go on with it. Absent once it is in use. */
const planFile = (folder) => path.join(folder, "pending.json");
function readPlan(folder) {
  const file = planFile(folder);
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
}

function removeVersion(repo, root) {
  if (!existsSync(root)) return;
  // Git leaves what it does not track; its own removal is slow on 100 000 files.
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  git(repo, "worktree", "prune");
}

/** Removes the versions nobody starts nor runs any more. By name: a path has several spellings. */
function removeOld({ repo, folder, keep }) {
  if (!existsSync(folder)) return;
  const kept = new Set(keep.filter(Boolean).map((root) => path.basename(root)));
  for (const { name } of readdirSync(folder, { withFileTypes: true })) {
    const root = path.join(folder, name);
    if (!kept.has(name) && existsSync(path.join(root, ".git"))) removeVersion(repo, root);
  }
}

/**
 * Makes `upstream` (null: nothing new) and our branch one version, built and checked in a folder of
 * its own. `build` and `check` throw to stop it.
 */
export async function makeVersion({ repo, folder, upstream, build, check, log, home }) {
  const branch = branchOf(repo);
  requireCommitted(repo);
  if (readPlan(folder))
    throw new Stop(
      `A version is unfinished: ${readPlan(folder).root}. Repair it and run --continue, or delete ${planFile(folder)}.`,
    );
  const ours = git(repo, "rev-parse", "HEAD");
  if (upstream && succeeds(repo, "merge-base", "--is-ancestor", upstream, ours)) {
    log(`Already up to date: ${branch} contains ${short(upstream)}.`);
    return null;
  }
  const inUse = [currentVersion(folder), runningVersion(home)];
  removeOld({ repo, folder, keep: inUse });
  const root = path.join(folder, `${short(upstream ?? ours)}-${short(ours)}`);
  if (inUse.includes(root)) {
    log(`Already the version in use: ${root}.`);
    return null;
  }
  mkdirSync(folder, { recursive: true });
  removeVersion(repo, root);
  git(repo, "worktree", "add", "--detach", root, ours);
  writeFileSync(planFile(folder), JSON.stringify({ root, ours, upstream }));
  if (upstream) {
    log(`Merging ${short(upstream)} into ${branch}...`);
    // What a merge taught once is applied again to the same conflict.
    const learnt = ["-c", "rerere.enabled=true", "-c", "rerere.autoupdate=true"];
    const message = `Merge Paseo main ${short(upstream)}`;
    const merged = succeeds(root, ...learnt, "merge", "--no-ff", "-m", message, upstream);
    const conflicts = git(root, "diff", "--name-only", "--diff-filter=U");
    if (!merged && conflicts)
      throw new Stop(
        `The merge needs a hand, in ${root}:\n${conflicts}\nCommit the result there, then run --continue. The version in use has not changed.`,
      );
    if (!merged && succeeds(root, "rev-parse", "-q", "--verify", "MERGE_HEAD"))
      git(root, "commit", "--no-edit");
    else if (!merged) throw new Stop(`Git could not merge ${short(upstream)} in ${root}.`);
  }
  return finishVersion({ repo, folder, build, check });
}

/** Builds and checks the pending version, then puts it in use. */
export async function finishVersion({ repo, folder, build, check }) {
  const plan = readPlan(folder);
  if (!plan) throw new Stop("No version is waiting.");
  const { root, ours } = plan;
  if (uncommitted(root)) throw new Stop(`Commit the repair in ${root} first.`);
  const made = git(root, "rev-parse", "HEAD");
  const again = `Repair it in ${root}, commit there, then run --continue. The version in use has not changed.`;
  for (const [name, step] of [
    ["build", build],
    ["checks", check],
  ]) {
    try {
      await step(root, plan);
    } catch (error) {
      if (!(error instanceof Stop)) throw error;
      throw new Stop(`The ${name} failed: ${error.message}\n${again}`);
    }
  }
  moveBranch(repo, { from: ours, to: made });
  // Before the first update, the repository itself was the version in use.
  const previous = currentVersion(folder) ?? repo;
  setCurrentVersion(folder, root);
  if (previous !== root)
    writeFileSync(path.join(folder, "previous.json"), JSON.stringify({ root: previous }));
  rmSync(planFile(folder));
  return root;
}

function isAtWork(home) {
  const file = path.join(home, "paseo.pid");
  if (!existsSync(file)) return false;
  try {
    process.kill(JSON.parse(readFileSync(file, "utf8")).pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Names the version before this one as the one to start, with its data when `data` is set. */
export function goBack({ folder, home, data, log }) {
  const file = path.join(folder, "previous.json");
  const root = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).root : null;
  if (!root || !existsSync(root))
    throw new Stop("The version before this one is not there any more.");
  if (data) {
    if (isAtWork(home)) throw new Stop('Stop its agents first: "Paseo (fork).cmd" --stop.');
    const kept = restoreData({ home, root });
    if (!kept) throw new Stop(`No data of ${root} is kept beside ${home}.`);
    log(`Its data are back, from ${kept}. Those of today are kept beside them.`);
  }
  const left = currentVersion(folder);
  setCurrentVersion(folder, root);
  writeFileSync(file, JSON.stringify({ root: left }));
  return root;
}

/** What a version takes while it is made, and what must stay free for everything else. */
const ROOM = 8 * 1024 ** 3;
function requireRoom(folder) {
  const { bavail, bsize } = statfsSync(path.dirname(folder));
  const free = bavail * bsize;
  if (free < ROOM)
    throw new Stop(
      `${(free / 1024 ** 3).toFixed(1)} GB free: a version needs ${ROOM / 1024 ** 3} GB while it is made.`,
    );
}

/** Half of a version only serves to build the app: phones' graphics, and the bundler's packages. */
function slim(root) {
  const modules = path.join(root, "node_modules");
  const phones = readdirSync(modules).filter((name) => name.startsWith("react-native-skia-"));
  for (const folder of [
    ...phones.map((name) => path.join(modules, name)),
    path.join(root, "packages/app/node_modules"),
    path.join(root, "packages/website/node_modules"),
  ])
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}

async function newestGreenCommit() {
  const response = await fetch(CI_RUNS, { headers: { "user-agent": "update-check" } });
  if (!response.ok)
    throw new Stop(`GitHub did not say which commit is green (${response.status}).`);
  const [run] = (await response.json()).workflow_runs;
  if (!run) throw new Stop("GitHub names no green commit.");
  return run.head_sha;
}

/** Runs a command of the version being made, its output in a log beside it. */
function runner(repo, folder, log) {
  const node = path.dirname(process.execPath);
  const name = Object.keys(process.env).find((key) => key.toLowerCase() === "path") ?? "PATH";
  const env = {
    ...process.env,
    [name]: `${node}${path.delimiter}${process.env[name]}`,
    electron_config_cache:
      process.env.electron_config_cache ?? path.resolve(repo, "../tools/electron-cache"),
  };
  return (what, command, root) => {
    log(`${what}...`);
    const started = Date.now();
    const file = path.join(folder, `${what.replaceAll(" ", "-")}.log`);
    const { status, stdout } = spawnSync(`${command} 2>&1`, {
      cwd: root,
      shell: true,
      env,
      windowsHide: true,
      maxBuffer: 1 << 30,
    });
    writeFileSync(file, stdout);
    if (status !== 0) throw new Stop(`${what} (its log: ${file})`);
    log(`  ${Math.round((Date.now() - started) / 1000)} s`);
  };
}

async function main() {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const folder = versionsFolder(repo);
  const home = path.resolve(process.env.ALPA_HOME ?? path.join(path.dirname(folder), "paseo-home"));
  const { log } = console;
  const run = runner(repo, folder, log);
  const steps = {
    repo,
    folder,
    home,
    log,
    build(root) {
      requireRoom(folder);
      run("npm ci", "npm ci --no-audit --no-fund", root);
      run("build server", "npm run build:server", root);
      run("build web app", "npm run build:daemon-web-ui", root);
      run("build window", "node scripts/alpa/build-desktop.mjs", root);
    },
    check(root) {
      run("typecheck", "npm run typecheck", root);
      run("tests", "node scripts/alpa/check.mjs", root);
      // Before the trial, which shows that nothing needed is gone.
      slim(root);
      run("window trial", "node scripts/alpa/test/desktop.mjs", root);
    },
  };
  const has = (option) => process.argv.includes(option);
  let root;
  if (has("--back")) root = goBack({ folder, home, log, data: has("--data") });
  else if (has("--continue")) root = await finishVersion(steps);
  else {
    let upstream = null;
    if (!has("--local")) {
      git(repo, "fetch", "--no-tags", "upstream", "main");
      const asked = has("--to") ? process.argv[process.argv.indexOf("--to") + 1] : null;
      upstream = git(repo, "rev-parse", `${asked ?? (await newestGreenCommit())}^{commit}`);
    }
    root = await makeVersion({ ...steps, upstream });
  }
  if (!root) return;
  log(`\nReady: ${root}`);
  log("It starts the next time Paseo (fork) starts with its agents stopped (--stop).");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main().catch((error) => {
    console.error(error instanceof Stop ? `\nStopped. ${error.message}` : error);
    process.exitCode = 1;
  });
}
