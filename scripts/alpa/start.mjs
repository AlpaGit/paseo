// Starts our fork: its built daemon, serving the app to the browser, with a home of its own (never
// ~/.paseo, which an installed Paseo uses). `ALPA_HOME` and `ALPA_PORT` change where; `--no-open`
// leaves the browser alone. Ctrl+C stops it.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const server = path.join(root, "packages/server");
const home = path.resolve(process.env.ALPA_HOME ?? path.join(root, "../paseo-home"));
const listen = `127.0.0.1:${process.env.ALPA_PORT ?? 6777}`;
const url = `http://${listen}`;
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
function open() {
  if (process.argv.includes("--no-open")) return;
  const [command, ...args] =
    process.platform === "win32"
      ? ["cmd", "/c", "start", "", url]
      : [process.platform === "darwin" ? "open" : "xdg-open", url];
  spawn(command, args, { stdio: "ignore", detached: true, windowsHide: true }).unref();
}

if (await answers()) {
  console.log(`Already running: ${url}`);
  open();
  process.exit(0);
}
if (!existsSync(path.join(server, "dist/server/web-ui/index.html"))) {
  console.error("Not built yet: run `npm run build:server`, then `npm run build:daemon-web-ui`.");
  process.exit(1);
}
if (!existsSync(path.join(home, "config.json"))) {
  mkdirSync(home, { recursive: true });
  const config = {
    version: 1,
    daemon: { listen, relay: { enabled: false } },
    features: { webUi: { enabled: true } },
  };
  writeFileSync(path.join(home, "config.json"), `${JSON.stringify(config, null, 2)}\n`);
}

const daemon = spawn(process.execPath, ["dist/scripts/supervisor-entrypoint.js"], {
  cwd: server,
  stdio: "inherit",
  env: {
    ...process.env,
    PASEO_HOME: home,
    PASEO_LISTEN: listen,
    PASEO_WEB_UI_ENABLED: "true",
    PASEO_LOCAL_MODELS_DIR: path.join(home, "models"),
  },
});
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => daemon.kill(signal));
daemon.once("exit", (code) => process.exit(code ?? 0));
for (let tries = 0; tries < 120 && !(await answers()); tries++)
  await new Promise((resolve) => setTimeout(resolve, 500));
if (await answers()) {
  console.log(`Ready: ${url}`);
  open();
}
