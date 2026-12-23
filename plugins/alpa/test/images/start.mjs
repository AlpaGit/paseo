import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isolatedEnv } from "../isolated-env.mjs";
import { picture } from "./picture.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../../..");
const demo = path.join(root, ".dev", "alpa-images");
const [home, paseoHome, project] = ["home", "paseo-home", "projet-demo"].map((name) =>
  path.join(demo, name),
);
const listen = "127.0.0.1:6798";

const running = await fetch(`http://${listen}/api/health`).catch(() => null);
if (running) throw new Error(`This demo already runs on ${listen}`);

function write(file, content) {
  mkdirSync(path.dirname(file), { recursive: true });
  const isText = typeof content === "string" || Buffer.isBuffer(content);
  writeFileSync(file, isText ? content : JSON.stringify(content, null, 2));
}
function codexLogin(login, email) {
  const claims = { email, "https://api.openai.com/auth": { chatgpt_plan_type: "plus" } };
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return {
    tokens: { access_token: login, account_id: `account-${login}`, id_token: `e30.${body}.` },
  };
}

if (process.argv.includes("--reset")) rmSync(demo, { recursive: true, force: true });
if (!existsSync(demo)) {
  write(path.join(project, "README.md"), "# Projet de démonstration\n");
  for (const [name, width, height] of [
    ["large-sombre", 1280, 800],
    ["large-clair", 1280, 800],
    ["telephone-sombre", 390, 844],
    ["telephone-clair", 390, 844],
  ])
    write(path.join(project, "captures", `${name}.png`), picture(width, height, name));
  write(path.join(home, ".codex", "auth.json"), codexLogin("perso", "perso@example.test"));
  write(
    path.join(paseoHome, "alpa", "accounts", "codex-boulot", "auth.json"),
    codexLogin("boulot", "boulot@example.test"),
  );
  const token = path.join("antigravity-cli", "antigravity-oauth-token");
  write(path.join(home, ".gemini", token), "perso");
  write(path.join(paseoHome, "alpa", "accounts", "google-boulot", token), "boulot");
  const account = (id, kind, name) => ({ id, kind, name, manualOnly: false });
  write(path.join(paseoHome, "alpa", "accounts.json"), {
    version: 1,
    accounts: [
      account("claude", "claude", null),
      account("codex", "codex", "Perso"),
      account("codex-boulot", "codex", "Boulot"),
      account("google", "google", "Perso"),
      account("google-boulot", "google", "Boulot"),
    ],
    readings: {},
    limits: {},
    waits: {},
  });
  write(path.join(paseoHome, "config.json"), {
    version: 1,
    daemon: {
      listen,
      cors: { allowedOrigins: ["*"] },
      relay: { enabled: false },
      // The fake logins have no usage to read, and a real service would be asked for it.
      usage: { enabled: false },
    },
  });
}

const daemon = spawn(
  process.execPath,
  ["--import", "tsx", "scripts/supervisor-entrypoint.ts", "--dev"],
  {
    cwd: path.join(root, "packages/server"),
    stdio: "inherit",
    windowsHide: true,
    env: {
      ...isolatedEnv({ home, bin: [path.join(here, "bin")] }),
      PASEO_HOME: paseoHome,
      PASEO_LISTEN: listen,
      // Either one on downloads a speech model.
      PASEO_DICTATION_ENABLED: "0",
      PASEO_VOICE_MODE_ENABLED: "0",
    },
  },
);
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => daemon.kill(signal));
daemon.once("exit", (code) => process.exit(code ?? 0));
