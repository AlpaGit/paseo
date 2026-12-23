import type { RoomsRuntime } from "./runtime.js";

let shared: RoomsRuntime | null = null;

/** The one runtime: a second one would write over its files. */
export function shareRooms(runtime: RoomsRuntime): () => void {
  shared = runtime;
  return () => {
    if (shared === runtime) shared = null;
  };
}

/** What the import does with rooms: brings one whole with what was said there, and takes it back. */
export type ImportedRooms = Pick<RoomsRuntime, "bring" | "sizeOf" | "takeBack">;

export function importedRooms(): ImportedRooms | null {
  return shared;
}
