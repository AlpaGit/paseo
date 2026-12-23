import { imageStore } from "./store.js";

/** Lets go of the images of a chat that was just deleted. Answers the bytes given back. */
export function forgetImages(agentId: string): Promise<number> {
  return imageStore().forget(agentId);
}
