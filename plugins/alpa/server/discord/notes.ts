import { open, readdir } from "node:fs/promises";
import path from "node:path";
import { DiscordError } from "./reply.js";

const MAX_NOTE_BYTES = 256 * 1024;
const TITLE_BYTES = 200;

/** The start of a file, and its whole size. */
async function readStart(file: string, bytes: number): Promise<{ text: string; size: number }> {
  const handle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(Math.min(bytes, size)));
    return { text: buffer.toString("utf8", 0, bytesRead), size };
  } finally {
    await handle.close();
  }
}

/** The notes of the user's own Discord summaries: Markdown files, read without any bridge. */
export async function readNotes(folder: string, slug: string | undefined): Promise<string> {
  const directory = path.join(folder, "notes");
  const names = await readdir(directory).catch(() => []);
  const slugs = names
    .filter((name) => name.endsWith(".md"))
    .map((name) => name.slice(0, -".md".length))
    .sort();
  if (slug !== undefined) {
    // Only a listed name is opened, so a slug cannot lead out of the folder.
    if (!slugs.includes(slug)) throw new DiscordError(`No note named "${slug}".`);
    return (await readStart(path.join(directory, `${slug}.md`), MAX_NOTE_BYTES)).text;
  }
  const lines = await Promise.all(
    slugs.map(async (name) => {
      const { text, size } = await readStart(path.join(directory, `${name}.md`), TITLE_BYTES);
      return `slug=${name} | ${text.split("\n", 1)[0]!.trim()} (${size} bytes)`;
    }),
  );
  return lines.join("\n") || "No Discord note saved on this computer.";
}
