import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isolatedEnv } from "../isolated-env.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../../..");
const demo = path.join(root, ".dev", "alpa-demo");
const [home, paseoHome, project] = ["home", "paseo-home", "projet-demo"].map((name) =>
  path.join(demo, name),
);
const accounts = path.join(paseoHome, "alpa", "accounts");

function write(file, content) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content, null, 2));
}
const claudeLogin = (accessToken) => ({
  claudeAiOauth: { accessToken, subscriptionType: "max", expiresAt: 4e12 },
});
function codexLogin(login, email) {
  const claims = Buffer.from(JSON.stringify({ email })).toString("base64url");
  return {
    tokens: { access_token: login, account_id: `account-${login}`, id_token: `e30.${claims}.` },
  };
}

if (process.argv.includes("--reset")) rmSync(demo, { recursive: true, force: true });
if (!existsSync(demo)) {
  write(path.join(project, "README.md"), "# Projet de démonstration\n");
  write(path.join(demo, "usage.json"), {
    perso: { email: "perso@example.test", fiveHours: 62, week: 34, weekResetsIn: 70 },
    "claude-boulot": { email: "boulot@example.test", fiveHours: 18, week: 41, weekResetsIn: 30 },
    "claude-client": { email: "client@example.test", fiveHours: 91, week: 77, weekResetsIn: 110 },
    chatgpt: { email: "perso@example.test", fiveHours: 35, week: 12, weekResetsIn: 90 },
    "google-perso": { fiveHours: 48, week: 22, weekResetsIn: 50 },
    "google-boulot": { fiveHours: 9, week: 15, weekResetsIn: 120 },
    "google-asso": { fiveHours: 71, week: 64, weekResetsIn: 20 },
    "codex-boulot": { email: "boulot@example.test", fiveHours: 4, week: 8, weekResetsIn: 140 },
  });
  write(path.join(home, ".claude", ".credentials.json"), claudeLogin("perso"));
  write(path.join(home, ".codex", "auth.json"), codexLogin("chatgpt", "perso@example.test"));
  write(path.join(accounts, "claude-boulot", ".credentials.json"), claudeLogin("claude-boulot"));
  write(path.join(accounts, "claude-client", ".credentials.json"), claudeLogin("claude-client"));
  write(
    path.join(accounts, "codex-boulot", "auth.json"),
    codexLogin("codex-boulot", "boulot@example.test"),
  );
  for (const id of ["google-perso", "google-boulot", "google-asso"])
    write(path.join(accounts, id, "antigravity-cli", "antigravity-oauth-token"), id);
  const account = (id, kind, name) => ({ id, kind, name, manualOnly: false });
  write(path.join(paseoHome, "alpa", "accounts.json"), {
    version: 1,
    accounts: [
      account("claude", "claude", "Perso"),
      account("codex", "codex", null),
      account("claude-boulot", "claude", "Boulot"),
      account("claude-client", "claude", "Client"),
      account("codex-boulot", "codex", "Boulot"),
      account("google-perso", "google", "Perso"),
      account("google-boulot", "google", "Boulot"),
      account("google-asso", "google", "Asso"),
    ],
    readings: {},
    limits: {},
    waits: {},
  });
  write(path.join(paseoHome, "config.json"), {
    version: 1,
    daemon: {
      listen: "127.0.0.1:6790",
      cors: { allowedOrigins: ["*"] },
      relay: { enabled: false },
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
      // Inherited by the daemon's worker, whose requests it answers.
      NODE_OPTIONS: `--import=${pathToFileURL(path.join(here, "usage-api.mjs")).href}`,
      ALPA_DEMO: demo,
      PASEO_HOME: paseoHome,
      PASEO_LISTEN: "127.0.0.1:6790",
      PASEO_LOCAL_MODELS_DIR: path.join(demo, "models"),
    },
  },
);
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => daemon.kill(signal));
daemon.once("exit", (code) => process.exit(code ?? 0));
