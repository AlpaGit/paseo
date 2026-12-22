import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isolatedEnv } from "../isolated-env.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../../..");
const demo = path.join(root, ".dev", "alpa-skills");
const home = path.join(demo, "home");
const paseoHome = path.join(demo, "paseo-home");
const listen = "127.0.0.1:6799";

/** A Rust project, a web one, an empty one, and a Paseo skill the CLI lists by itself. */
const FILES = {
  "moteur-rust/AGENTS.md": "# Moteur\n",
  "moteur-rust/Cargo.toml": '[package]\nname = "moteur"\n',
  "moteur-rust/src/lib.rs": "pub fn run() {}\n",
  "site-web/package.json": "{}\n",
  "site-web/src/App.tsx": "export const App = () => null;\n",
  "nouveau/README.md": "# Nouveau\n",
  "home/.claude/skills/paseo-handoff/SKILL.md":
    "---\nname: paseo-handoff\ndescription: Hand off.\n---\n\nPaseo's own text.\n",
};

if (process.argv.includes("--reset")) rmSync(demo, { recursive: true, force: true });
if (!existsSync(demo)) {
  const config = {
    version: 1,
    daemon: { listen, cors: { allowedOrigins: ["*"] }, relay: { enabled: false } },
  };
  const files = { ...FILES, "paseo-home/config.json": JSON.stringify(config) };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(demo, file)), { recursive: true });
    writeFileSync(path.join(demo, file), text);
  }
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
      DISCORD_MCP_PORT: "47942",
      ALPA_SKILLS_LOG: path.join(demo, "claude-stdin.jsonl"),
    },
  },
);
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => daemon.kill(signal));
daemon.once("exit", (code) => process.exit(code ?? 0));
