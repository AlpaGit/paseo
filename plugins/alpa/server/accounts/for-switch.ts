import type { A1paAccounts, Adoption } from "./adopt.js";

/** A turn that a1pa left unfinished. */
export interface TurnToResume {
  /** Fixed for one move: called again with it, nothing starts twice. */
  key: string;
  agentId: string;
  why: "cut" | "limit" | "failure";
  /** When the limit or the failure a1pa waited for ends. */
  until: number | null;
  /** The whole message, as it is sent. */
  text: string;
}

/** What the move from a1pa (`server/import`) asks of this folder. */
export interface AccountsForSwitch {
  /**
   * Takes note of a1pa's accounts and of its automatic switch, a1pa still running: nothing uses
   * them, reads their usage or offers them before `openAdopted`. Safe to run again.
   */
  adoptAccounts(from: A1paAccounts): Promise<Adoption>;
  /** a1pa has let go of its folder: the accounts are in use from here on. Safe to run again. */
  openAdopted(): Promise<void>;
  /**
   * Resumes turns, a few seconds apart, those of a limit once it ends. Resolved when all is on the
   * disk. From then on they follow the rules of any chat: limits, failures, other accounts.
   */
  resumeTurns(turns: readonly TurnToResume[]): Promise<void>;
  /** The agents whose resume is still to come. */
  turnsWaiting(): Promise<string[]>;
  /**
   * Back to a1pa: its accounts are forgotten and no resume of the move starts any more. Its folders
   * stay, with the latest login of each. Rejects with an `AccountsNotReturnedError` when some could
   * not be let go: those are whole and still here, the others are done. Safe to run again.
   */
  giveBackAccounts(): Promise<void>;
}

/** Until these are given back, a1pa would run on logins older than the ones here. */
export class AccountsNotReturnedError extends Error {
  constructor(
    /** As the user knows them. */
    readonly accounts: readonly string[],
    cause: unknown,
  ) {
    super(`Not given back to a1pa: ${accounts.join(", ")}`, { cause });
    this.name = "AccountsNotReturnedError";
  }
}

let current: AccountsForSwitch | null = null;

export function provideForSwitch(accounts: AccountsForSwitch): () => void {
  current = accounts;
  return () => {
    if (current === accounts) current = null;
  };
}

export function accountsForSwitch(): AccountsForSwitch {
  if (!current) throw new Error("The accounts are not ready yet");
  return current;
}

type Listener = (turn: { agentId: string; key: string }) => Promise<void>;
let listener: Listener | null = null;

/**
 * Runs once a chat's resume is in Paseo's queue, or the user wrote first and took its place: what
 * a1pa had queued behind the turn can follow. Until it resolves it is run again, after a restart too.
 */
export function whenTurnTaken(run: Listener): () => void {
  listener = run;
  return () => {
    if (listener === run) listener = null;
  };
}

export async function tellTurnTaken(turn: { agentId: string; key: string }): Promise<void> {
  await listener?.(turn);
}
