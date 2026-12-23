/** The agents whose work goes back to a1pa at this moment. */
let returning: ReadonlySet<string> = new Set();

export function closeTo(agentIds: Iterable<string>): void {
  returning = new Set(agentIds);
}

export function isReturning(agentId: string): boolean {
  return returning.has(agentId);
}

/** How long a start is held at most: the look at a1pa takes a moment. */
const CHECK_MS = 30_000;
let check: Promise<void> | null = null;

/**
 * As the daemon starts, nothing that came from a1pa works before it is sure that a1pa has not taken
 * its work back meanwhile. Call the answer once it is.
 */
export function holdUntilChecked(): () => void {
  let resolve = () => {};
  check = new Promise<void>((checked) => {
    resolve = checked;
  });
  const done = () => {
    clearTimeout(timer);
    check = null;
    resolve();
  };
  const timer = setTimeout(done, CHECK_MS);
  timer.unref();
  return done;
}

export function isBeingChecked(): boolean {
  return check !== null;
}

/** Before an agent opens: what it would be asked now would stay here, and a1pa not know of it. */
export async function passGate(agentId: string): Promise<void> {
  await check;
  if (returning.has(agentId))
    throw new Error("This chat is going back to a1pa: send the message there in a moment.");
}
