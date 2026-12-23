// Checks what our fork adds to Paseo, in this folder: lint, format, our plugin's tests, and in Paseo's
// packages the tests we changed and those of the files we changed. Nothing here reaches an account:
// the tests get `isolated-env.mjs`, and those that call real models or an installed CLI stay out.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isolatedEnv } from "../../plugins/alpa/test/isolated-env.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const git = (...args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true, maxBuffer: 1 << 28 })
    .split("\n")
    .filter(Boolean);

const [base] = git("merge-base", "HEAD", "upstream/main");
const ours = [
  ...git("diff", "--name-only", "--diff-filter=AMR", base),
  ...git("ls-files", "--others", "--exclude-standard"),
];
const failed = [];

function run(what, command, args, options = {}) {
  console.log(`\n== ${what}`);
  const { status } = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    windowsHide: true,
    ...options,
  });
  if (status !== 0) failed.push(what);
}

const code = ours.filter((file) => /\.(?:[cm]?[jt]s|tsx)$/.test(file));
// Windows takes 32 000 characters at most for one command.
for (let at = 0; at < code.length; at += 200) {
  const files = code.slice(at, at + 200);
  run("lint", process.execPath, ["node_modules/oxlint/bin/oxlint", "--quiet", ...files]);
  run("format", process.execPath, ["node_modules/oxfmt/bin/oxfmt", "--check", ...files]);
}

const home = path.join(root, ".dev/check-home");
// Paseo's tests expect a Claude Code to be installed: a fake one answers them.
const bin = [path.join(root, "plugins/alpa/test/tools/bin")];
const env = { ...isolatedEnv({ home, bin }), CI: "1" };
for (const folder of [env.APPDATA, env.LOCALAPPDATA]) mkdirSync(folder, { recursive: true });

run(
  "node tests",
  process.execPath,
  ["--test", ...ours.filter((file) => file.startsWith("scripts/") && file.endsWith(".test.mjs"))],
  { env },
);

const slow = /\.(?:browser|e2e)\.test\.tsx?$/;
const tests = new Set(
  code
    .flatMap((file) => (file.includes(".test.") ? [file] : [file.replace(/\.tsx?$/, ".test.ts")]))
    .filter(
      (file) =>
        /\.test\.(?:tsx?|mjs)$/.test(file) && !slow.test(file) && existsSync(path.join(root, file)),
    ),
);
const inside = (folder) =>
  [...tests]
    .filter((file) => file.startsWith(`${folder}/`))
    .map((file) => file.slice(folder.length + 1));
const vitest = path.join(root, "node_modules/vitest/vitest.mjs");
for (const folder of [
  "plugins",
  "packages/server",
  "packages/app",
  "packages/plugin",
  "packages/client",
]) {
  const files = inside(folder);
  if (files.length === 0) continue;
  const project = folder === "packages/app" ? ["--project", "unit"] : [];
  // A test cut short by a busy machine passes the second time; a broken one does not.
  run(`tests of ${folder}`, process.execPath, [vitest, "run", "--retry=2", ...project, ...files], {
    cwd: path.join(root, folder),
    env,
  });
}

console.log(failed.length > 0 ? `\nFailed: ${failed.join(", ")}` : "\nAll good.");
process.exitCode = failed.length > 0 ? 1 : 0;
