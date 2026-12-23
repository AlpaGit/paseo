import type { Importer } from "./importer.js";

let importer: Importer | null = null;

export function shareImporter(own: Importer): () => void {
  importer = own;
  return () => {
    if (importer === own) importer = null;
  };
}

/** The one importer: `switch` leads it. */
export function theImporter(): Importer {
  if (!importer) throw new Error("The import is not ready yet");
  return importer;
}

/** Whether conversations are being brought or taken back: nothing is tidied meanwhile. */
export function isImporting(): boolean {
  return importer?.isBusy ?? false;
}

export function whenImportEnds(run: () => void): () => void {
  let busy = false;
  return (
    importer?.follow(({ phase }) => {
      if (busy && phase === "idle") run();
      busy = phase !== "idle";
    }) ?? (() => undefined)
  );
}

/** Deleted here for good: the next import does not bring it back. */
export async function forgetImported(id: string): Promise<void> {
  await importer?.forgetDeleted(id);
}
