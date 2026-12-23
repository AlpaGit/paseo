import { imageStore } from "./store.js";

/**
 * The fork's history names the original's images: they stay for as long as either is there. A fork
 * is worth more than its images, so this never fails it.
 */
export async function shareImages(agentId: string, forkId: string): Promise<void> {
  try {
    await imageStore().share(agentId, forkId);
  } catch (error) {
    console.warn("[images] a fork does not keep the images of its original", error);
  }
}
