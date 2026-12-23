// Builds the desktop window of our fork into `packages/desktop/dist`: Electron itself when it is
// missing, Paseo's Electron process, then the app as Electron needs it. Run `npm run build:server` first.
import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const renderer = path.join(root, "packages/desktop/dist/renderer");

function run(command, folder, env = {}) {
  const { status } = spawnSync(command, {
    cwd: path.join(root, folder),
    stdio: "inherit",
    shell: true,
    env: { ...process.env, ...env },
  });
  if (status !== 0) process.exit(status ?? 1);
}

if (!existsSync(path.join(root, "node_modules/electron/dist/version")))
  run("node node_modules/electron/install.js", ".", {
    electron_config_cache:
      process.env.electron_config_cache ?? path.resolve(root, "../tools/electron-cache"),
  });
run("npm run build:main", "packages/desktop");
rmSync(renderer, { recursive: true, force: true });
run(`npx expo export --platform web --output-dir "${renderer}"`, "packages/app", {
  PASEO_WEB_PLATFORM: "electron",
});
