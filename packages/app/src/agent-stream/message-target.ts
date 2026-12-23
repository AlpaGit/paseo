/** A message of a chat that something outside the chat asks it to show. */
export interface MessageTarget {
  serverId: string;
  agentId: string;
  /** The timeline `seq` belongs to. */
  epoch: string;
  seq: number;
  role: "user" | "assistant";
  /** What to mark in the message for a moment. Empty marks nothing. */
  text: string;
}

const listeners = new Set<() => void>();
let asked: MessageTarget | null = null;

/** The chat shows the message once it is open and its history is loaded. A later ask replaces it. */
export function askForMessage(target: MessageTarget): void {
  asked = target;
  for (const listener of listeners) listener();
}

export function subscribeToMessageTarget(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getMessageTarget(): MessageTarget | null {
  return asked;
}

/** The chat that shows the message takes it, so nothing shows it twice. */
export function takeMessageTarget(target: MessageTarget): void {
  if (asked === target) asked = null;
}
