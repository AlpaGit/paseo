import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isolatedEnv } from "../isolated-env.mjs";
import { startFakeModels } from "./fake-models.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const demo = path.join(root, ".dev", "fork-demo");
const [host, port] = ["127.0.0.1", 6792];
const listen = `${host}:${port}`;

// Before anything is written: a second start would point the running demo at its own fake API.
await new Promise((resolve, reject) => {
  const probe = net.createServer().once("error", reject);
  probe.listen(port, host, () => probe.close(resolve));
});

if (process.argv.includes("--reset")) rmSync(demo, { recursive: true, force: true });
const [home, paseoHome, codexHome, claudeHome, project] = [
  "home",
  "paseo-home",
  "home/.codex",
  "home/.claude",
  "projet-demo",
].map((name) => path.join(demo, name));
for (const folder of [paseoHome, codexHome, claudeHome, project])
  mkdirSync(folder, { recursive: true });

const models = await startFakeModels();
writeFileSync(path.join(project, "README.md"), "# Projet de démonstration\n");
writeFileSync(
  path.join(codexHome, "config.toml"),
  `model = "gpt-5.5"
model_provider = "demo"
[model_providers.demo]
name = "demo"
base_url = "${models}/v1"
wire_api = "responses"
`,
);
writeFileSync(
  path.join(paseoHome, "config.json"),
  JSON.stringify({
    version: 1,
    daemon: {
      listen,
      cors: { allowedOrigins: ["*"] },
      relay: { enabled: false },
      // Usage sources read the system's keyring, which no home folder of its own hides.
      usage: { enabled: false },
    },
  }),
);

const daemon = spawn(
  process.execPath,
  ["--import", "tsx", "scripts/supervisor-entrypoint.ts", "--dev"],
  {
    cwd: path.join(root, "packages/server"),
    stdio: "inherit",
    windowsHide: true,
    env: {
      ...isolatedEnv({ home, real: ["claude", "codex"] }),
      CLAUDE_CONFIG_DIR: claudeHome,
      ANTHROPIC_BASE_URL: models,
      ANTHROPIC_API_KEY: "demo",
      // Paseo's tools reach the fake model at once, without a search for them.
      ENABLE_TOOL_SEARCH: "false",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      CODEX_HOME: codexHome,
      PASEO_HOME: paseoHome,
      PASEO_LISTEN: listen,
      PASEO_DICTATION_ENABLED: "0",
      PASEO_VOICE_MODE_ENABLED: "0",
    },
  },
);
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => daemon.kill(signal));
daemon.once("exit", (code) => process.exit(code ?? 0));
