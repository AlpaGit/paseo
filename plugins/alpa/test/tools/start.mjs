import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isolatedEnv } from "../isolated-env.mjs";
import { startFakeDiscord } from "./fake-discord.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../../..");
const demo = path.join(root, ".dev", "alpa-tools");
const home = path.join(demo, "home");
const paseoHome = path.join(demo, "paseo-home");
const listen = "127.0.0.1:6797";
/** Not the real shared bridge's port. */
const SHARED_PORT = 47932;

if (process.argv.includes("--reset")) rmSync(demo, { recursive: true, force: true });
if (!existsSync(demo)) {
  const notes = path.join(home, "Documents", "discord-notes", "notes");
  for (const folder of [
    path.join(home, ".claude"),
    notes,
    paseoHome,
    path.join(demo, "projet-demo"),
  ])
    mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(demo, "projet-demo", "README.md"), "# Projet de démonstration\n");
  writeFileSync(path.join(notes, "alex.md"), "# Alex\n\n- Maquette prête mardi.\n");
  writeFileSync(
    path.join(paseoHome, "config.json"),
    JSON.stringify({
      version: 1,
      daemon: { listen, cors: { allowedOrigins: ["*"] }, relay: { enabled: false } },
    }),
  );
}

const discord = process.argv.includes("--no-discord") ? null : startFakeDiscord(SHARED_PORT);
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
      DISCORD_MCP_PORT: String(SHARED_PORT),
    },
  },
);
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => daemon.kill(signal));
daemon.once("exit", (code) => {
  discord?.close();
  process.exit(code ?? 0);
});
