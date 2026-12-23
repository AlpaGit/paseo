// Starts our fork: its built daemon, with a home of its own (never ~/.paseo, which an installed Paseo
// uses), and its desktop window. Both go on alone once this ends. Started again, it shows the window
// there is.
//   --web      the app in the browser instead, with the daemon in this terminal: Ctrl+C stops it
//   --no-open  with --web, leaves the browser alone
//   --stop     closes the window and stops the daemon, so its agents too
//   --here     this folder's build, instead of the version `update.mjs` last put in use
// `ALPA_HOME` and `ALPA_PORT` change where.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  currentVersion,
  runningVersion,
  showProgram,
  takeData,
  versionsFolder,
} from "./versions.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const server = path.join(root, "packages/server");
const home = path.resolve(
  process.env.ALPA_HOME ?? path.join(path.dirname(versionsFolder(root)), "paseo-home"),
);
const port = process.env.ALPA_PORT ?? "6777";
const listen = `127.0.0.1:${port}`;
// The one the user started, when it handed over to the version in use.
const { ALPA_LAUNCHER: launcher = fileURLToPath(import.meta.url), ...ownEnv } = process.env;
const url = `http://${listen}`;
const has = (option) => process.argv.includes(option);
const daemonEnv = {
  ...ownEnv,
  PASEO_HOME: home,
  PASEO_LISTEN: listen,
  PASEO_WEB_UI_ENABLED: "true",
  PASEO_LOCAL_MODELS_DIR: path.join(home, "models"),
  // What shows this app when a1pa, which gave it its work, is started by habit.
  ALPA_SHOW: JSON.stringify([
    process.execPath,
    showProgram(home),
    ...(has("--web") ? ["--web"] : []),
  ]),
};

/** Whether the app would connect: the page is served a moment before connections are taken. */
async function answers() {
  const socket = new WebSocket(`ws://${listen}/ws`);
  const heard = (name) => new Promise((resolve) => socket.addEventListener(name, resolve));
  const event = await Promise.race([
    heard("open"),
    heard("error"),
    new Promise((resolve) => setTimeout(resolve, 2_000)),
  ]);
  socket.close();
  return event?.type === "open";
}
async function untilItAnswers() {
  for (let tries = 0; tries < 240; tries++) {
    if (await answers()) return true;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}
function needs(file, build) {
  if (existsSync(file)) return;
  console.error(`Not built yet: run ${build}.`);
  process.exit(1);
}

function prepareHome() {
  const file = path.join(home, "config.json");
  const config = existsSync(file)
    ? JSON.parse(readFileSync(file, "utf8"))
    : {
        version: 1,
        // On, so that a phone reaches this computer from anywhere, once it is paired. A trial writes
        // its own configuration first, with the relay off.
        daemon: { listen, relay: { enabled: true } },
        features: { webUi: { enabled: true } },
      };
  // Paseo gives agents its browser only once it is turned on. The user's own choice stays.
  const { tools, browserTools } = config.daemon ?? {};
  const undecided = tools?.groups?.browser === undefined && browserTools?.enabled === undefined;
  if (undecided)
    config.daemon = {
      ...config.daemon,
      tools: { ...tools, groups: { ...tools?.groups, browser: true } },
    };
  else if (existsSync(file)) return;
  mkdirSync(home, { recursive: true });
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
}

function openBrowser() {
  if (has("--no-open")) return;
  const [command, ...args] =
    process.platform === "win32"
      ? ["cmd", "/c", "start", "", url]
      : [process.platform === "darwin" ? "open" : "xdg-open", url];
  spawn(command, args, { stdio: "ignore", detached: true, windowsHide: true }).unref();
}

function electron(...options) {
  const env = {
    ...process.env,
    PASEO_HOME: home,
    PASEO_ELECTRON_USER_DATA_DIR: path.join(home, "desktop"),
    PASEO_TEST_APP_NAME: "Paseo (fork)",
    // Paseo's page for an unpackaged app. The window's own process answers this address.
    EXPO_DEV_URL: "paseo://app",
    // Our window has its own lock (`desktop/main.cjs`).
    PASEO_DISABLE_SINGLE_INSTANCE_LOCK: "1",
  };
  // Set in a terminal of an installed Paseo, they would make this one a command line.
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.PASEO_DESKTOP_CLI;
  const binary = createRequire(import.meta.url)("electron");
  return [binary, [path.join(root, "scripts/alpa/desktop"), ...options], { env, cwd: home }];
}

async function startDaemon() {
  prepareHome();
  takeData({ home, root, launcher, port, log: console.log });
  const module = path.join(server, "dist/server/server/daemon-instance.js");
  const { startDaemonInstance } = await import(pathToFileURL(module).href);
  await startDaemonInstance({
    home,
    command: process.execPath,
    args: [path.join(server, "dist/scripts/supervisor-entrypoint.js")],
    env: daemonEnv,
    mode: "deployment",
    timeoutMs: 120_000,
  });
}

function runDaemonHere() {
  prepareHome();
  takeData({ home, root, launcher, port, log: console.log });
  const daemon = spawn(process.execPath, ["dist/scripts/supervisor-entrypoint.js"], {
    cwd: server,
    stdio: "inherit",
    env: daemonEnv,
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => daemon.kill(signal));
  daemon.once("exit", (code) => process.exit(code ?? 0));
}

/** Asks the window to close, then waits until its process is gone. */
async function closeWindow() {
  // Electron keeps this file for as long as it runs. Only Windows names it so.
  const lock = path.join(home, "desktop", "lockfile");
  const windows = process.platform === "win32";
  if (windows ? !existsSync(lock) : !existsSync(path.dirname(lock))) return;
  const [command, args, options] = electron("--quit");
  spawnSync(command, args, { ...options, stdio: "ignore" });
  for (let tries = 0; tries < 100 && existsSync(lock); tries++)
    await new Promise((resolve) => setTimeout(resolve, 100));
}

/**
 * The version to start: the one at work as long as its daemon runs, so that its window goes with it,
 * else the one last put in use.
 */
async function versionToStart() {
  const next = currentVersion(versionsFolder(root)) ?? root;
  if (!(await answers())) return next;
  const running = runningVersion(home) ?? root;
  if (running !== next && !has("--stop"))
    console.log('A newer version is ready. It starts after "Paseo (fork).cmd" --stop.');
  return running;
}

if (!has("--here")) {
  const version = await versionToStart();
  if (path.resolve(version) !== root) {
    const its = path.join(version, "scripts/alpa/start.mjs");
    const { status } = spawnSync(process.execPath, [its, ...process.argv.slice(2), "--here"], {
      stdio: "inherit",
      env: { ...process.env, ALPA_HOME: home, ALPA_LAUNCHER: launcher },
    });
    process.exit(status ?? 1);
  }
}

if (has("--stop")) {
  await closeWindow();
  const cli = path.join(root, "packages/cli/dist/index.js");
  const stopped = spawnSync(process.execPath, [cli, "daemon", "stop", "--home", home], {
    stdio: "inherit",
  });
  process.exit(stopped.status ?? 1);
}

needs(
  path.join(server, "dist/server/web-ui/index.html"),
  "`npm run build:server`, then `npm run build:daemon-web-ui`",
);
if (has("--web")) {
  const running = await answers();
  if (!running) runDaemonHere();
  if (running || (await untilItAnswers())) {
    console.log(`${running ? "Already running" : "Ready"}: ${url}`);
    openBrowser();
  }
  if (running) process.exit(0);
} else {
  needs(
    path.join(root, "packages/desktop/dist/renderer/index.html"),
    "`node scripts/alpa/build-desktop.mjs`, or start with --web",
  );
  if (!(await answers())) {
    console.log("Starting...");
    await startDaemon();
    if (!(await untilItAnswers())) {
      console.error(`No answer from ${url}. Its log: ${path.join(home, "daemon.log")}`);
      process.exit(1);
    }
  }
  const [command, args, options] = electron();
  spawn(command, args, { ...options, stdio: "ignore", detached: true }).unref();
  console.log("Paseo is open. Closing its window leaves the agents at work.");
  console.log('To stop everything: "Paseo (fork).cmd" --stop');
}
