import type { Gap, Message } from "./format.js";
import { readToolCall, type Limits, type ToolDetail } from "./tool-calls.js";

export interface Image {
  id: string;
  fileName: string;
  mimeType: string;
  size: number;
  path: string;
}

interface AgentMessage {
  event: "message" | "finished";
  sender: { id: string; title?: string };
  text: string;
}

export type Item =
  | { type: "user_message"; text: string; images?: Image[] }
  | { type: "assistant_message"; text: string; messageId: string }
  | {
      type: "tool_call";
      callId: string;
      name: string;
      status: "completed" | "failed" | "canceled";
      error: string | null;
      detail: ToolDetail;
      agentMessage?: AgentMessage;
    }
  | { type: "notification"; level: "info" | "warning"; message: string }
  | { type: "plugin"; id: string; pluginId: string; kind: string; version: number; data: unknown };

/** A row of Paseo's history, as its timeline takes it. */
export interface Entry {
  item: Item;
  provider: string;
  timestamp: string;
  turnId?: string;
}

interface Open {
  entry: Entry;
  /** The call as a1pa kept it, until its result comes. */
  call: string | null;
  /** In the history since an earlier import, which had no result for its call. */
  written: boolean;
}

interface Options {
  provider: string;
  /** How much of each tool call is kept. */
  limits: Limits;
  /** The Paseo agent a1pa's chat `id` is. */
  agentIdOf(id: string): string;
  images(ids: readonly string[]): Promise<Image[]>;
}

/** Enough of a report to say what it is where only its detail is read. */
const REPORT_HEAD = 300;

/**
 * Turns a1pa's messages into rows, one at a time. A call waits for its result, and so do the rows
 * after it: a1pa logs a result when it comes, and the nth result of a turn answers its nth call.
 */
export class HistoryWriter {
  private readonly open: Open[] = [];
  private turnId: string | undefined;
  /** When the user last wrote. */
  lastUserAt: number | null = null;
  lastAt: number | null = null;

  constructor(private readonly options: Options) {}

  /** The rows that are ready once `message` is read. */
  async read(message: Message | Gap): Promise<Entry[]> {
    if ("lost" in message) {
      const text = `${message.lost} messages could not be read on a1pa's disk.`;
      const at = this.lastAt ?? 0;
      return this.add(at, { type: "notification", level: "warning", message: text });
    }
    const { kind, at, i, text } = message;
    this.lastAt = at;
    switch (kind) {
      case "user": {
        const ready = this.startTurn(i);
        this.lastUserAt = at;
        const images = message.images ? await this.options.images(message.images) : [];
        const item: Item = { type: "user_message", text, ...(images.length > 0 ? { images } : {}) };
        return [...ready, ...this.add(at, item)];
      }
      case "work":
        return [...this.startTurn(i), ...this.add(at, this.report(i, text))];
      case "a1pa":
      case "ai":
        // Its own id keeps it apart from the reply before it, which Paseo would join to it.
        return this.add(at, { type: "assistant_message", text, messageId: `a1pa-${i}` });
      case "note":
        return this.add(at, { type: "notification", level: "info", message: text });
      case "tool":
        this.open.push({
          entry: this.entry(at, this.call(i, text, null)),
          call: text,
          written: false,
        });
        return [];
      case "echo":
        return this.answer(i, text);
    }
  }

  /** Whether every row it was given is out: the history can be left there and gone on with. */
  get settled(): boolean {
    return this.open.length === 0;
  }

  /**
   * What was read so far is in the history already. A result still to come then goes to the row of
   * its call, which Paseo knows by its id.
   */
  goOnFromHere(): void {
    for (const held of this.open) held.written = true;
  }

  /** The rows still held: calls whose result never came. */
  end(): Entry[] {
    return this.release(this.open.length);
  }

  private release(count: number): Entry[] {
    const released = this.open.splice(0, count);
    return released.filter(({ written }) => !written).map(({ entry }) => entry);
  }

  private entry(at: number, item: Item): Entry {
    return {
      item,
      provider: this.options.provider,
      timestamp: new Date(at).toISOString(),
      ...(this.turnId ? { turnId: this.turnId } : {}),
    };
  }

  private startTurn(i: number): Entry[] {
    const held = this.end();
    this.turnId = `a1pa-${i}`;
    return held;
  }

  private add(at: number, item: Item): Entry[] {
    const entry = this.entry(at, item);
    if (this.open.length === 0) return [entry];
    this.open.push({ entry, call: null, written: false });
    return [];
  }

  private call(i: number, text: string, result: string | null): Item {
    const failed = result?.startsWith("error:") ?? false;
    const ended = failed ? "failed" : "completed";
    const error = failed ? (result?.split("\n", 1)[0] ?? null) : null;
    return {
      type: "tool_call",
      callId: `a1pa-${i}`,
      ...readToolCall(text, result, this.options.limits),
      status: result === null ? "canceled" : ended,
      error,
    };
  }

  private answer(i: number, result: string): Entry[] {
    const asked = this.open[0];
    // A result with no call before it: the call is in a part a1pa could not read.
    if (asked?.call == null) return [];
    const { item } = asked.entry;
    const id = item.type === "tool_call" ? Number(item.callId.slice("a1pa-".length)) : i;
    asked.entry.item = this.call(id, asked.call, result);
    asked.call = null;
    asked.written = false;
    const next = this.open.findIndex(({ call }) => call !== null);
    return this.release(next < 0 ? this.open.length : next);
  }

  /** What another chat, or a1pa itself, brought: `[Name] …`. */
  private report(i: number, text: string): Item {
    const [, title, body] = /^\[([^\]\n]{1,200})\]\s*([\s\S]*)$/u.exec(text) ?? [null, null, text];
    const sender = /\b[Cc]hat ([0-9a-f]{16})\b/u.exec((body ?? "").slice(0, REPORT_HEAD))?.[1];
    const row = {
      type: "tool_call",
      callId: `a1pa-${i}`,
      status: "completed",
      error: null,
    } as const;
    if (!sender) {
      return {
        ...row,
        name: "a1pa",
        detail: { type: "plain_text", ...(title ? { label: title } : {}), text: body, icon: "bot" },
      };
    }
    return {
      ...row,
      name: "agent_message",
      detail: { type: "plain_text", text: (body ?? "").slice(0, REPORT_HEAD), icon: "bot" },
      agentMessage: {
        event: "message",
        sender: { id: this.options.agentIdOf(sender), ...(title ? { title } : {}) },
        text: body ?? "",
      },
    };
  }
}
