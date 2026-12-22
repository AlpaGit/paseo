import { randomUUID } from "node:crypto";

const PREFIX = "alpa-";

/**
 * The id of a message this plugin sends into a chat. Every feature that sends one uses it, so the
 * others can tell it from what the user writes: Paseo keeps the id with the message.
 */
export function pluginMessageId(feature: string): string {
  return `${PREFIX}${feature}-${randomUUID()}`;
}

interface TimelineItem {
  type: string;
  clientMessageId?: string;
}

/**
 * Whether a person wrote this. The apps give every message an id. Paseo's own resume after a
 * restart has none, and it shows other agents, wake-ups and schedules as tool calls.
 */
export function isWrittenByUser(item: TimelineItem): boolean {
  const id = item.type === "user_message" ? item.clientMessageId : undefined;
  return id !== undefined && !id.startsWith(PREFIX);
}
