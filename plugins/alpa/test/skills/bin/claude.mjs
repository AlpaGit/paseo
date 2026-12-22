// The fake Claude Code of ../../tools, with what it is told kept in ALPA_SKILLS_LOG: the
// instructions of each session, as they reach the real one.
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const fake = fileURLToPath(new URL("../../tools/bin/claude.mjs", import.meta.url));
const child = spawn(process.execPath, [fake, ...process.argv.slice(2)], {
  stdio: ["pipe", "inherit", "inherit"],
  windowsHide: true,
});
process.stdin.on("data", (chunk) => {
  if (process.env.ALPA_SKILLS_LOG) appendFileSync(process.env.ALPA_SKILLS_LOG, chunk);
});
process.stdin.pipe(child.stdin);
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => child.kill(signal));
child.once("exit", (code) => process.exit(code ?? 0));
