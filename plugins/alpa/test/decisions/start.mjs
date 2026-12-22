import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isolatedEnv } from "../isolated-env.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../../..");
const demo = path.join(root, ".dev", "alpa-decisions");
const home = path.join(demo, "home");
const paseoHome = path.join(demo, "paseo-home");
const listen = "127.0.0.1:6795";

if (process.argv.includes("--reset")) rmSync(demo, { recursive: true, force: true });
if (!existsSync(demo)) {
  for (const folder of [path.join(home, ".claude"), paseoHome, path.join(demo, "projet-demo")])
    mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(demo, "projet-demo", "README.md"), "# Projet de démonstration\n");
  writeFileSync(
    path.join(paseoHome, "config.json"),
    JSON.stringify({
      version: 1,
      daemon: { listen, cors: { allowedOrigins: ["*"] }, relay: { enabled: false } },
    }),
  );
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
      PASEO_LOCAL_MODELS_DIR: path.join(demo, "models"),
    },
  },
);
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => daemon.kill(signal));
daemon.once("exit", (code) => process.exit(code ?? 0));
