// `agy acp --login`, as agy 1.6.2 drives it without a browser, without any network.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const folder = args[args.indexOf("--gemini_dir") + 1];
if (args[0] !== "acp" || args[1] !== "--login" || !process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE)
  process.exit(2);
process.stdout.write("Open this link in a browser to log in with Google:\n\n");
process.stdout.write("  https://accounts.google.com/o/oauth2/auth?state=fake\n\n");
process.stdout.write("Then paste the authorization code, and press Enter:\n");
createInterface({ input: process.stdin }).once("line", (line) => {
  if (line !== "4/good") process.exit(1);
  mkdirSync(path.join(folder, "antigravity-cli"), { recursive: true });
  writeFileSync(path.join(folder, "antigravity-cli", "antigravity-oauth-token"), "{}");
  process.exit(0);
});
