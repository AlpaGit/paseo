/** Everything but the chats that runs a CLI on an account: readings of its usage, images. */
export class AccountUses {
  private readonly running = new Map<string, Set<Promise<unknown>>>();
  private readonly closed = new Map<string, AbortController>();

  /** Runs what uses the account's login. `signal` aborts when the account goes. */
  async during<T>(accountId: string, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const closing = this.closed.get(accountId) ?? new AbortController();
    closing.signal.throwIfAborted();
    this.closed.set(accountId, closing);
    const use = run(closing.signal);
    const uses = this.running.get(accountId) ?? new Set();
    this.running.set(accountId, uses.add(use));
    try {
      return await use;
    } finally {
      uses.delete(use);
    }
  }

  isClosed(accountId: string): boolean {
    return this.closed.get(accountId)?.signal.aborted === true;
  }

  /** Stops what can be, and resolves once nothing uses the account. Nothing starts until `open`. */
  async close(accountId: string): Promise<void> {
    const closing = this.closed.get(accountId) ?? new AbortController();
    this.closed.set(accountId, closing);
    closing.abort(new Error("The account is being removed"));
    await Promise.allSettled(this.running.get(accountId) ?? []);
  }

  open(accountId: string): void {
    this.closed.delete(accountId);
  }
}
