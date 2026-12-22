import type { LeftOut } from "../../shared/import/contracts.js";
import { isDefaultAccount, type Account } from "../accounts/store.js";
import type { Conversation, Header } from "./format.js";

const KINDS: Readonly<Record<string, Account["kind"]>> = {
  "anthropic-account": "claude",
  "chatgpt-account": "codex",
  "google-account": "google",
};

const SERVICES: Readonly<Record<Account["kind"], string>> = {
  claude: "Claude",
  codex: "ChatGPT",
  google: "Google",
};

function plain(name: string | null | undefined): string {
  return (name ?? "").trim().toLowerCase();
}

/**
 * The account here of each of a1pa's, by its id there: the one of the same kind and name. a1pa does
 * not tell an account's address, and two of one name settle nothing. The CLI's own login is no
 * match to write down: it is what a chat without an account runs on.
 */
export function matchAccounts(
  { connectors }: Pick<Header, "connectors">,
  accounts: readonly Account[],
): Map<string, string> {
  const matches = new Map<string, string>();
  for (const { id, kind, name } of connectors) {
    const named = accounts.filter(
      (account) =>
        account.kind === KINDS[kind] && plain(name) && plain(account.name) === plain(name),
    );
    const [account] = named;
    if (account && named.length === 1 && !isDefaultAccount(account)) matches.set(id, account.id);
  }
  return matches;
}

/** a1pa's accounts whose chats go on with the CLI's own login here. */
export function listUnmatchedAccounts(
  { connectors }: Pick<Header, "connectors">,
  chats: readonly Pick<Conversation, "pick">[],
  matches: ReadonlyMap<string, string>,
): LeftOut[] {
  const used = new Set(chats.map(({ pick }) => pick?.connector));
  return connectors.flatMap(({ id, kind, name }): LeftOut[] => {
    const service = KINDS[kind];
    if (!service || !used.has(id) || matches.has(id)) return [];
    return [{ id, kind: "account", title: name ?? id, detail: SERVICES[service] }];
  });
}
