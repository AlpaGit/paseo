/** The fields of Paseo's stored timeline rows that are shown. Any other item type prints as JSON. */
export interface StoredItem {
  [key: string]: unknown;
  type: string;
  text?: string;
  message?: string;
  name?: string;
  status?: string;
  callId?: string;
  error?: unknown;
  detail?: Record<string, unknown>;
  agentMessage?: { sender?: { id: string; title?: string | null }; text?: string };
  items?: { text: string; completed: boolean }[];
}

export interface StoredRow {
  timestamp: string;
  item: StoredItem;
  /** A prompt as the agent got it, with the text of its attachments. */
  providerPromptText?: string;
}

export interface MessageText {
  label: string;
  body: string;
}

/** Text Paseo wraps around a prompt for its own needs: it repeats what other messages hold. */
const PASEO_WRAPPING = /<(?:paseo-|chat-history-summary)/;

function promptText({ item, providerPromptText }: StoredRow): string {
  const text = item.text ?? "";
  if (!providerPromptText || providerPromptText.length <= text.length) return text;
  const isWhole = providerPromptText.includes(text) && !PASEO_WRAPPING.test(providerPromptText);
  return isWhole ? providerPromptText : text;
}

function isTextPart(part: unknown): part is { text: string } {
  return (
    typeof part === "object" && part !== null && "text" in part && typeof part.text === "string"
  );
}

/** Tool results are often text inside JSON inside JSON; the text alone reads better and costs less. */
function plain(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.length > 0 && value.every(isTextPart))
    return value.map((part) => part.text).join("\n");
  if (typeof value === "object" && value !== null) {
    const [[key, only] = [], ...others] = Object.entries(value);
    if (others.length === 0 && (key === "output" || key === "content")) return plain(only);
  }
  return JSON.stringify(value) ?? "";
}

function field(name: string, value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  const text = plain(value);
  return text.includes("\n") ? `${name}:\n${text}` : `${name}: ${text}`;
}

function toolText(item: StoredItem, subagents: ReadonlyMap<string, string>): MessageText {
  const { sender, text } = item.agentMessage ?? {};
  if (sender && text !== undefined)
    return { label: `message from agent ${sender.title ?? ""} (${sender.id})`, body: text };
  const { type: _type, icon: _icon, ...detail } = item.detail ?? {};
  const lines = Object.entries(detail).map(([name, value]) => field(name, value));
  lines.push(field("error", item.error));
  lines.push(field("conversation", subagents.get(item.callId ?? "")));
  return {
    label: `tool ${item.name} (${item.status})`,
    body: lines.filter((line) => line !== null).join("\n"),
  };
}

const NO_SUBAGENTS: ReadonlyMap<string, string> = new Map();

/** A message word for word: nothing is summed up or cut here. */
export function messageText(
  row: StoredRow,
  subagents: ReadonlyMap<string, string> = NO_SUBAGENTS,
): MessageText {
  const { item } = row;
  switch (item.type) {
    case "user_message":
      return { label: "user", body: promptText(row) };
    case "assistant_message":
      return { label: "assistant", body: item.text ?? "" };
    case "reasoning":
      return { label: "reasoning", body: item.text ?? "" };
    case "tool_call":
      return toolText(item, subagents);
    case "todo":
      return {
        label: "tasks",
        body: (item.items ?? [])
          .map(({ text, completed }) => `- [${completed ? "x" : " "}] ${text}`)
          .join("\n"),
      };
    case "error":
    case "notification":
      return { label: item.type, body: item.message ?? "" };
    case "plugin":
      return { label: `card ${String(item.kind)}`, body: JSON.stringify(item.data) };
    default: {
      const { type, ...rest } = item;
      return { label: type, body: JSON.stringify(rest) };
    }
  }
}

export function minute(timestamp: string): string {
  return `${timestamp.slice(0, 16)}Z`;
}
