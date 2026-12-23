// Shows Paseo (fork). The launcher copies this into the data folder, whose path never changes, for
// programs that keep a way to show it: a1pa, once it has given its work. The versions come and go.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const home = path.dirname(fileURLToPath(import.meta.url));
const { launcher, root, port } = JSON.parse(
  readFileSync(path.join(home, "alpa-running.json"), "utf8"),
);
const file = [launcher, path.join(root, "scripts/alpa/start.mjs")].find((name) => existsSync(name));
if (!file) {
  console.error("Paseo (fork) was moved. Start it once from its new folder.");
  process.exit(1);
}
const { status } = spawnSync(process.execPath, [file, ...process.argv.slice(2)], {
  stdio: "inherit",
  windowsHide: true,
  env: { ...process.env, ALPA_HOME: home, ALPA_PORT: port },
});
process.exit(status ?? 1);
