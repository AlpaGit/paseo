import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { terminateProcess } from "@getpaseo/plugin/server";

const EXIT_MS = 2_000;
const TOO_LONG = "No answer in";

interface Message {
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string };
}

type Notice = (method: string, params: unknown) => void;

/** A CLI driven by JSON lines: answers to what is asked, and notices as they come. */
export class LineRpc {
  private nextId = 1;
  private readonly asked = new Map<
    number | string,
    { resolve(result: unknown): void; reject(error: Error): void }
  >();
  private closed: Error | null = null;
  onNotice: Notice = () => undefined;
  onClose: (error: Error) => void = () => undefined;

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly name: string,
  ) {
    createInterface({ input: child.stdout }).on("line", (line) => this.receive(line));
    child.stderr.resume();
    child.stdin.on("error", () => undefined);
    child.once("error", (error) => this.close(error));
    child.once("close", () => this.close(new Error(`${name} stopped`)));
  }

  ask(method: string, params: unknown): Promise<unknown> {
    if (this.closed) return Promise.reject(this.closed);
    const id = this.nextId++;
    this.send({ id, method, params });
    return new Promise((resolve, reject) => this.asked.set(id, { resolve, reject }));
  }

  send(message: Message): void {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  }

  private receive(line: string): void {
    let message: Message;
    try {
      message = JSON.parse(line) as Message;
    } catch {
      return;
    }
    const { id, method, params, result, error } = message;
    if (method !== undefined) {
      if (id === undefined) this.onNotice(method, params);
      // An approval or a question: there is nobody to answer it.
      else this.send({ id, error: { code: -32601, message: "Not supported" } });
      return;
    }
    const waiting = id === undefined ? undefined : this.asked.get(id);
    if (!waiting) return;
    this.asked.delete(id!);
    if (error) waiting.reject(new Error(error.message ?? `${this.name} refused`));
    else waiting.resolve(result);
  }

  private close(error: Error): void {
    if (this.closed) return;
    this.closed = error;
    for (const { reject } of this.asked.values()) reject(error);
    this.asked.clear();
    this.onClose(error);
  }
}

/** A CLI leaves by itself once its input closes; one that does not is stopped. */
export async function end(child: ChildProcessWithoutNullStreams): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null) return;
  const left = once(child, "close", { signal: AbortSignal.timeout(EXIT_MS) });
  child.stdin.end();
  await left.catch(() => terminateProcess(child)).catch(() => undefined);
}

/** Rejects with the reason of `signal`, or in words `isTooLong` knows. */
export function within<Result>(
  ms: number,
  signal: AbortSignal,
  task: Promise<Result>,
): Promise<Result> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${TOO_LONG} ${ms / 1000} s`)), ms);
    const stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    task.then(resolve, reject).finally(() => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
    });
  });
}

/** Asking again would keep the user waiting as long. */
export function isTooLong(message: string): boolean {
  return message.startsWith(TOO_LONG);
}
