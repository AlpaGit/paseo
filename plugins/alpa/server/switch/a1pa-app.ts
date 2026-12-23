import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { z } from "zod";
import { problemSchema, workingSchema, type Working } from "../../shared/switch/contracts.js";
import { findA1pa } from "../import/a1pa.js";
import { writeWhole } from "../write-file.js";
import type { Progress } from "./journal.js";

/** What `a1pa-tui hand-over` and `take-back` say, a line each time it changes: a1pa's STORAGE.md §10. */
const lineSchema = z.union([
  z.object({ state: z.enum(["waiting", "working"]), working: workingSchema }),
  z.object({ state: z.string(), said: z.string().default("") }),
]);

export type Handed =
  | { moved: true }
  /** It did not go, and goes on as before. */
  | { moved: false; problem: z.infer<typeof problemSchema> };

/** What went on here, by a1pa's ids. */
export interface Back {
  /** Names this return: a1pa does its part in each chat once. */
  id: string;
  /** Their cut turns, waiting messages and queues are not a1pa's to do any more. */
  wentOn: string[];
  /** What was still to be asked here, in order. */
  toSend: Record<string, string[]>;
  /** Where each chat's wake-ups stand, by their names. */
  wakes: Record<string, Record<string, Progress>>;
  tasks: Record<string, Progress>;
}
export const NOTHING_DONE: Back = { id: "", wentOn: [], toSend: {}, wakes: {}, tasks: {} };

/** a1pa as a program to speak with: the switch's only way to act on it. */
export interface A1paApp {
  /** What works in it now; `null` once it has let go. */
  look(): Promise<Working | null>;
  /** It lets go, once nothing works in it or at once. Aborted, it is left as it was. */
  handOver(options: {
    now: boolean;
    /** The program that asks this app for the work back. */
    back: readonly string[];
    signal: AbortSignal;
    onWorking(working: Working): void;
  }): Promise<Handed>;
  /** It takes its work back, and opens. */
  takeBack(back: Back, file: string): Promise<void>;
}

const UNKNOWN_COMMAND = 2;

interface Ended {
  code: number | null;
  last: { state: string; said: string } | null;
}

export function a1paApp(env: NodeJS.ProcessEnv, open: readonly string[]): A1paApp {
  async function run(
    args: readonly string[],
    options: { signal?: AbortSignal; onWorking?(working: Working): void } = {},
  ): Promise<Ended> {
    const program = await findA1pa(env);
    const { A1PA_CONVERSATION: _, ...clean } = env;
    const own = env.ALPA_CLI_HOME;
    const child = spawn(program, [...args, "--json"], {
      env: own ? { ...clean, HOME: own, USERPROFILE: own } : clean,
      signal: options.signal,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let last: Ended["last"] = null;
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      const read = lineSchema.safeParse(parse(line));
      if (!read.success) return;
      if ("working" in read.data) options.onWorking?.(read.data.working);
      else last = read.data;
    });
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    return { code, last };
  }

  return {
    async look() {
      let working: Working | null = null;
      const { code, last } = await run(["hand-over", "--look"], {
        onWorking: (found) => (working = found),
      });
      if (working) return working;
      if (last?.state === "moved") return null;
      throw new A1paAppError(problemOf(code, last));
    },

    async handOver({ now, back, signal, onWorking }) {
      const args = [
        "hand-over",
        ...(now ? ["--now"] : []),
        ...open.flatMap((arg) => ["--open", arg]),
        ...back.flatMap((arg) => ["--back", arg]),
      ];
      try {
        const { code, last } = await run(args, { signal, onWorking });
        if (last?.state === "moved") return { moved: true };
        // It begins nothing more, and waits for its agents' windows: it is asked again.
        if (last?.state === "leaving") return this.handOver({ now, back, signal, onWorking });
        return { moved: false, problem: problemOf(code, last) };
      } catch (error) {
        if (!signal.aborted) throw error;
        await run(["hand-over", "--cancel"]);
        return { moved: false, problem: { kind: "failed", detail: "" } };
      }
    },

    async takeBack({ id, wentOn, toSend, wakes, tasks }, file) {
      const back = JSON.stringify({ id, went_on: wentOn, to_send: toSend, wakes, tasks });
      await writeWhole(file, back);
      const { code, last } = await run(["take-back", "--went-on", file]);
      if (last?.state !== "back") throw new A1paAppError(problemOf(code, last));
    },
  };
}

export class A1paAppError extends Error {
  constructor(readonly problem: z.infer<typeof problemSchema>) {
    super(problem.detail || problem.kind);
  }
}

function problemOf(code: number | null, last: Ended["last"]): z.infer<typeof problemSchema> {
  if (code === UNKNOWN_COMMAND) return { kind: "outdated", detail: "" };
  const known = problemSchema.shape.kind.safeParse(last?.state);
  return { kind: known.success ? known.data : "failed", detail: last?.said ?? `(${code})` };
}

function parse(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}
