// `claude auth login`, as Claude Code 2.1 drives it, without any network.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

if (process.argv.slice(2).join(" ") !== "auth login --claudeai") process.exit(2);
process.stdout.write("Opening browser to sign in…\n");
process.stdout.write("If the browser didn't open, visit: https://claude.example/cai/oauth/author");
process.stdout.write("ize?code=true&state=fake\n");
createInterface({ input: process.stdin }).once("line", (line) => {
  if (line !== "good#state") {
    process.stderr.write("Invalid code\n");
    process.exit(1);
  }
  writeFileSync(path.join(process.env.CLAUDE_CONFIG_DIR, ".credentials.json"), "{}");
  process.exit(0);
});
