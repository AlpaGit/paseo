import { expect, test } from "vitest";
import { accountEnv } from "./logins.js";
import type { Account } from "./store.js";

const account = (kind: Account["kind"], id: string): Account => ({
  id,
  kind,
  name: null,
  manualOnly: false,
});

// Paseo starts a CLI on the daemon's environment, then the provider entry's, then this one.
test.each([
  ["claude", "ANTHROPIC_API_KEY"],
  ["claude", "ANTHROPIC_AUTH_TOKEN"],
  ["claude", "CLAUDE_CODE_OAUTH_TOKEN"],
  ["claude", "CLAUDE_CODE_USE_BEDROCK"],
  ["claude", "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD"],
  ["claude", "CLAUDE_CODE_USE_MANTLE"],
  ["codex", "CODEX_API_KEY"],
  ["codex", "CODEX_ACCESS_TOKEN"],
  ["google", "GEMINI_API_KEY"],
  ["google", "GOOGLE_API_KEY"],
] as const)("a chosen %s account wins over an inherited %s", (kind, key) => {
  const inherited = { [key]: "someone else" };
  const env = { ...inherited, ...accountEnv(account(kind, `${kind}-work`), "/work") };
  expect(env[key]).toBe("");
});

test("the CLI's own login keeps what the user set for it", () => {
  expect(accountEnv(account("claude", "claude"), "/unused")).toEqual({});
  expect(accountEnv(account("codex", "codex"), "/unused")).toEqual({});
});
