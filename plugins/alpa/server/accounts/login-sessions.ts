import type { LoginError, LoginView } from "../../shared/accounts/contracts.js";
import type { LoginProcess } from "./login-process.js";

const LIFETIME_MS = 15 * 60_000;

interface Session {
  process: LoginProcess | null;
  view: LoginView;
  listeners: Set<(view: LoginView) => void>;
  expiry: ReturnType<typeof setTimeout>;
}

/** One sign-in per account, which any screen can join, leave and join again until it ends. */
export class LoginSessions {
  private readonly sessions = new Map<string, Session>();

  follow(
    accountId: string,
    start: (onView: (view: LoginView) => void) => Promise<LoginProcess>,
    listener: (view: LoginView) => void,
  ): () => void {
    const session = this.sessions.get(accountId) ?? this.open(accountId, start);
    session.listeners.add(listener);
    listener(session.view);
    return () => session.listeners.delete(listener);
  }

  async submitCode(accountId: string, code: string): Promise<LoginError | null> {
    const process = this.sessions.get(accountId)?.process;
    return process ? process.submitCode(code) : "ended";
  }

  cancel(accountId: string): void {
    const session = this.sessions.get(accountId);
    if (!session) return;
    if (session.process) session.process.cancel();
    else this.publish(accountId, session, { state: "failed", error: "ended" });
  }

  dispose(): void {
    for (const accountId of this.sessions.keys()) this.cancel(accountId);
  }

  private open(
    accountId: string,
    start: (onView: (view: LoginView) => void) => Promise<LoginProcess>,
  ): Session {
    const session: Session = {
      process: null,
      view: { state: "starting" },
      listeners: new Set(),
      expiry: setTimeout(() => this.cancel(accountId), LIFETIME_MS),
    };
    session.expiry.unref();
    this.sessions.set(accountId, session);
    void start((view) => this.publish(accountId, session, view)).then(
      (process) => {
        session.process = process;
        if (this.sessions.get(accountId) !== session) process.cancel();
        return undefined;
      },
      () => this.publish(accountId, session, { state: "failed", error: "failed" }),
    );
    return session;
  }

  private publish(accountId: string, session: Session, view: LoginView): void {
    if (this.sessions.get(accountId) !== session) return;
    session.view = view;
    if (view.state === "done" || view.state === "failed") {
      this.sessions.delete(accountId);
      clearTimeout(session.expiry);
    }
    for (const listener of session.listeners) listener(view);
  }
}
