import type { AccountKind, AccountState } from "./contracts.js";

export const KIND_LABEL: Record<AccountKind, string> = {
  claude: "Claude",
  codex: "ChatGPT",
  google: "Google",
};

/** The Paseo provider an account's chats run on, which also names its usage source. */
export const KIND_PROVIDER: Record<AccountKind, string> = {
  claude: "claude",
  codex: "codex",
  google: "antigravity",
};

export const FRESH_PROVIDER_PREFIX = "codex-alpa-";

/** The kind of account a provider runs on, or null when it has a login of its own. */
export function accountKind(provider: string | null | undefined): AccountKind | null {
  switch (provider) {
    case "claude":
      return "claude";
    case "codex":
      return "codex";
    case "antigravity":
      return "google";
    default:
      // The providers a new Codex session is opened on, see server/accounts/runtime.ts.
      return provider?.startsWith(FRESH_PROVIDER_PREFIX) ? "codex" : null;
  }
}

/**
 * The account of a chat that names none: the preferred one, the CLI's own login unless another was
 * chosen, or the first signed-in account when that one is signed out.
 */
export function fallbackAccount<
  Account extends {
    id: string;
    kind: AccountKind;
    state: AccountState;
    manualOnly: boolean;
    isPreferred: boolean;
  },
>(accounts: readonly Account[], kind: AccountKind): Account | undefined {
  const ofKind = accounts.filter((account) => account.kind === kind);
  const own = ofKind.find((account) => account.isPreferred) ?? ofKind.find(({ id }) => id === kind);
  if (own?.state !== "signed_out") return own;
  return (
    ofKind.find(
      (account) =>
        !account.manualOnly && account.state !== "signed_out" && account.state !== "unknown",
    ) ?? own
  );
}

/**
 * What a usage window or a limit is about when it is not the whole account: a model, a model family,
 * or one of the two groups Google counts apart (`gemini`, and `3p` for Claude and GPT).
 */
export function windowScope(windowId: string): string | null {
  const google = /^(gemini|3p)-/.exec(windowId);
  if (google) return google[1]!;
  const scoped = /^(?:weekly_(?:model|surface)_|limit:)(.+?)(?::[a-z0-9_]+)?$/.exec(windowId);
  return scoped ? decodeURIComponent(scoped[1]!).toLowerCase() : null;
}

export function scopeBinds(scope: string | null, model: string | null): boolean {
  if (scope === null) return true;
  if (model === null) return false;
  const name = model.toLowerCase();
  if (scope === "3p") return /^(?:claude|gpt)-/.test(name);
  return scope
    .split(/[^a-z0-9.]+/)
    .filter(Boolean)
    .every((word) => name.includes(word));
}
