import type { Switcher } from "./switcher.js";

let shared: Promise<Switcher> | null = null;

export function shareSwitch(switcher: Promise<Switcher>): () => void {
  shared = switcher;
  return () => {
    if (shared === switcher) shared = null;
  };
}

/** A move from a1pa is under way, or the user has not seen how it ended: nothing is tidied. */
export async function isSwitchUnseen(): Promise<boolean> {
  try {
    return (await shared)?.isUnseen ?? false;
  } catch {
    // Its journal does not read: whether something moved is not known.
    return true;
  }
}
