import { expect, test } from "vitest";
import type { Account } from "../accounts/store.js";
import { listUnmatchedAccounts, matchAccounts } from "./account-match.js";

const account = (id: string, kind: Account["kind"], name: string | null): Account => ({
  id,
  kind,
  name,
  manualOnly: false,
});
const header = {
  connectors: [
    { id: "claude-2", kind: "anthropic-account", name: "Work " },
    { id: "google", kind: "google-account", name: "Work" },
    { id: "chatgpt", kind: "chatgpt-account", name: "Twice" },
    { id: "claude", kind: "anthropic-account" },
    { id: "key", kind: "openai-api", name: "Work" },
  ],
};
const accounts = [
  account("claude", "claude", null),
  account("claude-work", "claude", "work"),
  account("codex-a", "codex", "Twice"),
  account("codex-b", "codex", "Twice"),
];

test("an account is matched by its kind and its name, never by a guess", () => {
  expect([...matchAccounts(header, accounts)]).toEqual([["claude-2", "claude-work"]]);
});

test("the accounts in use with no match are told, by their name", () => {
  const chats = ["claude-2", "google", "claude", "key"].map((connector) => ({
    pick: { connector, model: "m" },
  }));
  const left = listUnmatchedAccounts(header, chats, matchAccounts(header, accounts));
  expect(left.map(({ kind, title }) => [kind, title])).toEqual([
    ["account", "Work"],
    ["account", "claude"],
  ]);
});
