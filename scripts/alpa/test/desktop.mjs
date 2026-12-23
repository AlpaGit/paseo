// Tries the desktop window with nothing real: a home, a port and an Electron folder of its own, a fake
// Claude Code, and a window kept off the screen. It checks that the app connects, that an agent opens
// and reads a page with Paseo's browser tools, that a second launch shows the same window, that agents
// outlive it, and that `--stop` leaves nothing. `--web` measures the same start in a browser.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { isolatedEnv } from "../../../plugins/alpa/test/isolated-env.mjs";

const run = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const trial = path.join(root, ".dev", "alpa-desktop");
const [home, paseoHome, project] = ["home", "paseo-home", "projet-demo"].map((name) =>
  path.join(trial, name),
);
const shots = path.join(root, ".a1pa", "screenshots", "desktop");
const [port, debugPort, pagePort] = [6798, 6799, 6800];
const web = process.argv.includes("--web");

rmSync(trial, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
for (const folder of [path.join(home, ".claude"), paseoHome, project, shots])
  mkdirSync(folder, { recursive: true });
writeFileSync(path.join(project, "README.md"), "# Projet de démonstration\n");
// A repository of its own: the sidebar would name the workspace by the branch ours is on.
execFileSync("git", ["init", "-q", project], { windowsHide: true });
// The launcher turns the relay on in a home that has no configuration: a trial never reaches it.
writeFileSync(
  path.join(paseoHome, "config.json"),
  JSON.stringify({
    version: 1,
    daemon: { listen: `127.0.0.1:${port}`, relay: { enabled: false } },
    features: { webUi: { enabled: true } },
  }),
);
const env = {
  ...isolatedEnv({ home, bin: [path.join(root, "plugins/alpa/test/tools/bin")] }),
  ALPA_HOME: paseoHome,
  ALPA_PORT: String(port),
  ALPA_APP_ID: "Paseo.Fork.Trial",
  ALPA_WINDOW: "hidden",
  PASEO_ELECTRON_FLAGS: `--remote-debugging-port=${debugPort} --disable-features=CalculateNativeWinOcclusion`,
  // Either one on downloads a speech model.
  PASEO_DICTATION_ENABLED: "0",
  PASEO_VOICE_MODE_ENABLED: "0",
};
delete env.PASEO_CORS_ORIGINS;

const launch = (...options) =>
  run(process.execPath, [path.join(root, "scripts/alpa/start.mjs"), ...options, "--here"], { env });
const cli = async (...args) =>
  (
    await run(
      process.execPath,
      [path.join(root, "packages/cli/dist/index.js"), ...args, "--home", paseoHome],
      { env, cwd: project, maxBuffer: 1e8 },
    )
  ).stdout;
/** Every process under the daemon and under the window (or the `--web` browser), with its memory in MB. */
function processes() {
  const query =
    "$m = @{}; Get-Process | ForEach-Object { $m[$_.Id] = $_.PrivateMemorySize64 }; ConvertTo-Json -Compress @(Get-CimInstance Win32_Process | ForEach-Object { @{ id = $_.ProcessId; parent = $_.ParentProcessId; mb = $m[[int]$_.ProcessId] / 1MB; line = $_.CommandLine } })";
  const all = JSON.parse(
    execFileSync("powershell", ["-NoProfile", "-Command", query], {
      encoding: "utf8",
      maxBuffer: 1e8,
      windowsHide: true,
    }),
  );
  const under = (roots) => {
    const found = new Set(roots);
    for (let size = -1; size !== found.size; ) {
      size = found.size;
      for (const { id, parent } of all) if (found.has(parent)) found.add(id);
    }
    return all.filter(({ id }) => found.has(id));
  };
  const lock = path.join(paseoHome, "paseo.pid");
  const daemon = existsSync(lock) ? [JSON.parse(readFileSync(lock, "utf8")).pid] : [];
  const profile = all.filter(({ line }) => line?.includes(trial) && line.includes("--type="));
  return { daemon: under(daemon), app: under(profile.map(({ parent }) => parent)) };
}
const memory = (list) =>
  `${list.length} processes, ${Math.round(list.reduce((sum, { mb }) => sum + mb, 0))} MB`;
const windows = async (browser) =>
  browser
    .contexts()
    .flatMap((context) => context.pages())
    .filter((page) => page.url().startsWith("paseo:"));
async function connect() {
  for (let tries = 0; tries < 100; tries++) {
    const browser = await chromium
      .connectOverCDP(`http://127.0.0.1:${debugPort}`)
      .catch(() => null);
    if (browser && (await windows(browser)).length > 0) return browser;
    await browser?.close();
    await delay(100);
  }
  throw new Error("The window did not open");
}
const site = createServer((_request, response) => {
  response.setHeader("content-type", "text/html; charset=utf-8");
  response.end("<title>Page d'essai</title><h1>Le phare est rouge</h1><button>Allumer</button>");
}).listen(pagePort, "127.0.0.1");

const say = (text) => console.log(text);
const timed = async (what, work) => {
  const start = performance.now();
  const result = await work();
  say(`${what}: ${Math.round(performance.now() - start)} ms`);
  return result;
};
async function until(what, check) {
  for (let tries = 0; tries < 200; tries++) {
    if (await check()) return;
    await delay(100);
  }
  throw new Error(`Never happened: ${what}`);
}
/** The lock and the window go at once; Electron's last processes can take ten seconds more. */
const nothingLeft = () =>
  timed("last process gone", () =>
    until("nothing runs", () => Object.values(processes()).every((list) => list.length === 0)),
  );
/** A first visit asks about the look of the app and about our plugin. */
async function settleIn(page) {
  // Either question may be over the other.
  await page
    .getByRole("button", { name: "Allow", exact: true })
    .dispatchEvent("click", {}, { timeout: 60_000 });
  await page.getByRole("button", { name: "Skip setup" }).dispatchEvent("click");
}
const input = (page) => page.getByRole("textbox").first();

/**
 * The way to the pairing QR code, as the user takes it. The relay is off here, so the daemon has no
 * code to give: the page is handed a made-up one, which leads nowhere.
 */
async function tryPairing(page, name) {
  const { relay } = JSON.parse(await cli("daemon", "status", "--json"));
  assert.equal(relay.enabled, false);
  // Nothing listens at this relay: the code is drawn from the offer, and nobody scans it.
  const made = {
    v: 2,
    serverId: "essai",
    daemonPublicKeyB64: "ZXNzYWk=",
    relay: { endpoint: "127.0.0.1:9", useTls: false },
  };
  const link = `https://app.paseo.sh/#offer=${Buffer.from(JSON.stringify(made)).toString("base64url")}`;
  await page.addInitScript((url) => {
    const parse = JSON.parse;
    JSON.parse = (...args) => {
      const value = parse(...args);
      const message = value?.message ?? value;
      if (message?.type === "daemon.get_pairing_offer.response" && window.madeUpOffer)
        Object.assign(message.payload, { relayEnabled: true, url });
      return value;
    };
  }, link);
  for (const offer of [false, true]) {
    await page.goto(new URL("/", page.url()).href);
    await page.evaluate((value) => (window.madeUpOffer = value), offer);
    await page.getByRole("button", { name: "Settings", exact: true }).click({ timeout: 60_000 });
    await page.getByText("Devices", { exact: true }).first().click();
    await page.getByRole("button", { name: "Pair or invite", exact: true }).click();
    if (offer) await page.getByRole("button", { name: "Create invite", exact: true }).click();
    await (
      offer
        ? page.getByLabel("Pairing QR code")
        : page.getByRole("button", { name: "Enable relay", exact: true })
    ).waitFor({ timeout: 10_000 });
    await page.screenshot({
      path: path.join(shots, `pairing-${name}-${offer ? "code" : "relay-off"}.png`),
    });
  }
  say("the pairing code is where the user looks for it");
}

async function tryDesktop() {
  await launch();
  let browser = await connect();
  let [page] = await windows(browser);
  await settleIn(page);
  await browser.close();
  await timed("window closed and daemon stopped", () => launch("--stop"));
  await nothingLeft();

  // From here on, what the user has every day.
  const start = performance.now();
  await launch();
  say(`launcher done: ${Math.round(performance.now() - start)} ms`);
  browser = await connect();
  [page] = await windows(browser);
  await input(page).waitFor({ timeout: 60_000 });
  say(`everything started, app ready: ${Math.round(performance.now() - start)} ms`);
  await delay(5_000);
  const { daemon, app } = processes();
  say(`memory: daemon ${memory(daemon)}; window ${memory(app)}`);

  const agent = await askAgent(`browser_new_tab {"url":"http://127.0.0.1:${pagePort}/"}`);
  const opened = await agent.log();
  const [, browserId] = /browserId=([\w-]+)/.exec(opened) ?? [];
  assert.ok(browserId, opened);
  await agent.send(`browser_snapshot {"browserId":"${browserId}"}`);
  assert.match(await agent.log(), /Le phare est rouge/);
  say("the agent opened the page and read it");
  await page.getByText("projet-demo", { exact: true }).nth(1).click();
  await page.mouse.move(900, 600);
  await delay(3_000);
  await page.screenshot({ path: path.join(shots, "agent-browser.png") });

  await launch();
  await delay(2_000);
  assert.equal((await windows(browser)).length, 1);
  assert.equal(processes().app[0]?.id, app[0].id);
  say("a second launch kept the one window");

  await page.evaluate(() => window.close());
  await until("the window is gone", () => processes().app.length === 0);
  assert.equal(processes().daemon[0].id, daemon[0].id);
  say("closing the window left the daemon");
  await browser.close();
  // The debugging port of the window that left is free again a moment later.
  await delay(1_000);

  const again = performance.now();
  await launch();
  browser = await connect();
  [page] = await windows(browser);
  await input(page).waitFor({ timeout: 60_000 });
  say(`window opened again, app ready: ${Math.round(performance.now() - again)} ms`);
  await tryPairing(page, "window");
  await browser.close();
}

/** Today's way, in a headless Edge with a profile of its own. */
async function tryWeb() {
  const open = async () => {
    const context = await chromium.launchPersistentContext(path.join(trial, "browser"), {
      channel: "msedge",
    });
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(`http://127.0.0.1:${port}`);
    return { context, page };
  };
  const starts = () => {
    const child = spawn(
      process.execPath,
      [path.join(root, "scripts/alpa/start.mjs"), "--web", "--no-open"],
      { env, stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
    );
    return new Promise((resolve, reject) => {
      child.stdout.on("data", (text) => String(text).includes("Ready:") && resolve());
      child.once("exit", () => reject(new Error("The daemon did not start")));
    });
  };
  await starts();
  const first = await open();
  await settleIn(first.page);
  await first.context.close();
  await launch("--stop");

  const start = performance.now();
  await starts();
  say(`launcher done: ${Math.round(performance.now() - start)} ms`);
  const { context, page } = await open();
  await input(page).waitFor({ timeout: 60_000 });
  say(`everything started, app ready: ${Math.round(performance.now() - start)} ms`);
  await delay(5_000);
  const { daemon, app } = processes();
  say(`memory: daemon ${memory(daemon)}; browser ${memory(app)}`);
  await tryPairing(page, "web");
  await context.close();
}

async function askAgent(prompt) {
  const { agentId } = JSON.parse(
    await cli("run", "--provider", "claude", "--title", "Le phare", prompt, "--json"),
  );
  return {
    log: () => cli("logs", agentId, "--json"),
    send: (text) => cli("send", agentId, text),
  };
}

try {
  await (web ? tryWeb() : tryDesktop());
} finally {
  await launch("--stop").catch(({ message }) => say(message));
  site.close();
}
await nothingLeft();
say("nothing left running");
