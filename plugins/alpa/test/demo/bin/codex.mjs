// Only what the accounts need of Codex: its version and its sign-in.
if (process.argv.includes("--version")) {
  console.log("codex-cli 0.177.1");
} else {
  await import("../../fake-codex.mjs");
}
