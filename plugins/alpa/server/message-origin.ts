import { randomUUID } from "node:crypto";

const PREFIX = "alpa-";

/**
 * The id of a message this plugin sends into a chat. Every feature that sends one uses it, so the
 * others can tell it from what the user writes: Paseo keeps the id with the message.
 */
export function pluginMessageId(feature: string): string {
  return `${PREFIX}${feature}-${randomUUID()}`;
}

/** The one message that resumes a chat of a1pa's: the same id, however often it is tried. */
export function handedMessageId(key: string): string {
  return `${PREFIX}switch-${key}`;
}

interface TimelineItem {
  type: string;
  clientMessageId?: string;
}

/** Whether this plugin sent it, by itself or for the user's gesture; of `feature` when it is named. */
export function isWrittenByPlugin(item: TimelineItem, feature = ""): boolean {
  const start = feature ? `${PREFIX}${feature}-` : PREFIX;
  return item.type === "user_message" && (item.clientMessageId?.startsWith(start) ?? false);
}

/**
 * Whether a person wrote this. The apps give every message an id. Paseo's own resume after a
 * restart has none, and it shows other agents, wake-ups and schedules as tool calls.
 */
export function isWrittenByUser(item: TimelineItem): boolean {
  const id = item.type === "user_message" ? item.clientMessageId : undefined;
  return id !== undefined && !id.startsWith(PREFIX);
}
