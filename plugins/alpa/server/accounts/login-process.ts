import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { spawnProcess, terminateProcess } from "@getpaseo/plugin/server";
import type { LoginError, LoginView } from "../../shared/accounts/contracts.js";

// How each CLI's own sign-in is driven follows paseo-claude-codex-accounts by kevguy (MIT), itself
// after ZeroSub (MIT). See plugins/alpa/THIRD_PARTY_NOTICES.md. No token ever crosses this file:
// the CLI writes the login in the folder it is given.

const PAGE_TIMEOUT_MS = 30_000;
const CODE_TIMEOUT_MS = 20_000;
const EXIT_GRACE_MS = 2_000;
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]/g;

export interface LoginProcess {
  submitCode(code: string): Promise<LoginError | null>;
  cancel(): void;
}

export interface LoginProcessInput {
  command: readonly [string, ...string[]];
  env: NodeJS.ProcessEnv;
  onView(view: LoginView): void;
}

/** Tells the outcome once; whatever the CLI does afterwards is its shutdown. */
class Outcome {
  settled = false;
  private readonly timer: ReturnType<typeof setTimeout>;

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly onView: (view: LoginView) => void,
  ) {
    this.timer = setTimeout(() => this.fail("no_page"), PAGE_TIMEOUT_MS);
    child.once("error", (error) =>
      this.fail((error as NodeJS.ErrnoException).code === "ENOENT" ? "cli_missing" : "failed"),
    );
    child.stdin.on("error", () => undefined);
  }

  waiting(view: Extract<LoginView, { state: "waiting" }>): void {
    clearTimeout(this.timer);
    if (!this.settled) this.onView(view);
  }

  done(): void {
    this.finish({ state: "done" });
  }

  fail(error: LoginError): void {
    this.finish({ state: "failed", error });
  }

  private finish(view: LoginView): void {
    if (this.settled) return;
    this.settled = true;
    clearTimeout(this.timer);
    this.onView(view);
    this.child.stdin.end();
    // Closed input ends the CLI; it gets a moment, since it may still be writing its login.
    setTimeout(
      () => void terminateProcess(this.child).catch(() => undefined),
      EXIT_GRACE_MS,
    ).unref();
  }
}

function withDefault<Value>(answer: Promise<Value>, otherwise: Value, ms: number): Promise<Value> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<Value>((resolve) => {
    timer = setTimeout(() => resolve(otherwise), ms);
  });
  return Promise.race([answer, late]).finally(() => clearTimeout(timer));
}

/** `claude auth login`: opens the browser on this computer, and prints a page for any other. */
export function startClaudeLogin(input: LoginProcessInput): LoginProcess {
  return startPageLogin({
    ...input,
    args: ["auth", "login", "--claudeai"],
    page: /https:\/\/[^\s"'<>]*\/oauth\/authorize[^\s"'<>]*(?=\s)/,
    // The page shows `code#state`; half of it is refused only after the CLI has given up.
    code: /^\S+#\S+$/,
    asksCode: true,
  });
}

/**
 * `agy acp --login`. Told it has no browser, agy prints a page for any device and takes the code it
 * ends on, or that page's whole address; otherwise it opens the browser on this computer.
 */
export function startGoogleLogin(
  input: LoginProcessInput & { folder: string | null; method: "browser" | "code" },
): LoginProcess {
  const asksCode = input.method === "code";
  return startPageLogin({
    ...input,
    env: { ...input.env, ...(asksCode ? { AGY_CLI_NONINTERACTIVE_HEADLESS: "1" } : {}) },
    args: ["acp", "--login", ...(input.folder ? ["--gemini_dir", input.folder] : [])],
    page: /https:\/\/accounts\.google\.com\/[^\s"'<>]+(?=\s)/,
    code: /^\S+$/,
    asksCode,
  });
}

function startPageLogin(
  input: LoginProcessInput & {
    args: readonly string[];
    page: RegExp;
    code: RegExp;
    asksCode: boolean;
  },
): LoginProcess {
  const [command, ...prefix] = input.command;
  const child = spawnProcess(command, [...prefix, ...input.args], {
    env: input.env,
    stdio: "pipe",
  });
  const outcome = new Outcome(child, input.onView);
  let output = "";
  let shown = false;
  let answered: ((error: LoginError | null) => void) | null = null;
  function read(chunk: string): void {
    if (shown) return;
    output += chunk.replace(ANSI, "");
    const url = input.page.exec(output)?.[0];
    if (!url) return;
    shown = true;
    outcome.waiting({ state: "waiting", url, code: null, asksCode: input.asksCode });
  }
  child.stdout.setEncoding("utf8").on("data", read);
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    read(chunk);
    if (/invalid.{0,30}code|code.{0,30}invalid/i.test(chunk)) answered?.("code_refused");
  });
  child.once("close", (code) => {
    const wasAnswering = answered;
    if (code === 0) outcome.done();
    else outcome.fail(wasAnswering ? "code_refused" : "failed");
    wasAnswering?.(code === 0 ? null : "code_refused");
  });
  return {
    submitCode(raw) {
      const code = raw.trim();
      if (!input.code.test(code)) return Promise.resolve("code_format");
      if (outcome.settled) return Promise.resolve("ended");
      const answer = new Promise<LoginError | null>((resolve) => {
        answered = resolve;
      });
      child.stdin.write(`${code}\n`);
      // Silence is a code still being checked: the outcome then comes through the view.
      return withDefault(answer, null, CODE_TIMEOUT_MS);
    },
    cancel: () => outcome.fail("ended"),
  };
}

interface CodexMessage {
  id?: unknown;
  method?: unknown;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message?: unknown };
}

function codexError(message: unknown): LoginError {
  const text = typeof message === "string" ? message : "";
  return /device.?(?:code|auth)/i.test(text) &&
    /disabled|not enabled|unsupported|not available/i.test(text)
    ? "device_code_off"
    : "failed";
}

/** `codex app-server`: its sign-in, in a browser on this computer or by a code on any device. */
export function startCodexLogin(
  input: LoginProcessInput & { method: "browser" | "code" },
): LoginProcess {
  const [command, ...prefix] = input.command;
  const child = spawnProcess(command, [...prefix, "app-server"], { env: input.env, stdio: "pipe" });
  const outcome = new Outcome(child, input.onView);
  const send = (message: Record<string, unknown>) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

  function receive(message: CodexMessage): void {
    if (message.method === "account/login/completed") {
      if (message.params?.success === true) outcome.done();
      else outcome.fail(codexError(message.params?.error));
      return;
    }
    if (typeof message.method === "string") {
      if (message.id !== undefined)
        send({ id: message.id, error: { code: -32601, message: "Not supported" } });
      return;
    }
    if (message.error) return outcome.fail(codexError(message.error.message));
    if (message.id === 1) {
      send({ method: "initialized" });
      send({
        id: 2,
        method: "account/login/start",
        params: { type: input.method === "browser" ? "chatgpt" : "chatgptDeviceCode" },
      });
      return;
    }
    if (message.id !== 2) return;
    const { authUrl, verificationUrl, userCode } = message.result ?? {};
    if (input.method === "browser" && typeof authUrl === "string")
      outcome.waiting({ state: "waiting", url: authUrl, code: null, asksCode: false });
    else if (typeof verificationUrl === "string" && typeof userCode === "string")
      outcome.waiting({ state: "waiting", url: verificationUrl, code: userCode, asksCode: false });
    else outcome.fail("failed");
  }

  let buffer = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    const lines = (buffer + chunk).split("\n");
    buffer = lines.pop()!;
    for (const line of lines) {
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message && typeof message === "object") receive(message as CodexMessage);
    }
  });
  child.stderr.resume();
  child.once("close", () => outcome.fail("failed"));
  send({
    id: 1,
    method: "initialize",
    params: { clientInfo: { name: "paseo-alpa", title: "Paseo", version: "1" } },
  });
  return {
    submitCode: () => Promise.resolve("ended"),
    cancel: () => outcome.fail("ended"),
  };
}
