/** The agents whose work goes back to a1pa at this moment. */
let returning: ReadonlySet<string> = new Set();

export function closeTo(agentIds: Iterable<string>): void {
  returning = new Set(agentIds);
}

export function isReturning(agentId: string): boolean {
  return returning.has(agentId);
}

/** Before an agent opens: what it would be asked now would stay here, and a1pa not know of it. */
export function refuseWhileReturning(agentId: string): void {
  if (returning.has(agentId))
    throw new Error("This chat is going back to a1pa: send the message there in a moment.");
}
