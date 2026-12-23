import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatOf } from "./format.js";

/** Where an agent's words for a file lead: a path of this computer, or one from its folder. */
export function locate(named: string, cwd: string, platform = process.platform): string {
  const name = named.trim();
  if (name.startsWith("file:")) return fileURLToPath(name);
  if (/^~(?=$|[\\/])/.test(name)) return path.join(homedir(), name.slice(1));
  // Git Bash writes a drive as its first folder.
  const drive = platform === "win32" ? /^\/([a-z])\/(.*)$/i.exec(name) : null;
  return drive
    ? path.win32.join(`${drive[1]!.toUpperCase()}:\\`, drive[2]!)
    : path.resolve(cwd, name);
}

export type Located = { file: string; format: string } | { problem: string };

/** The image an agent names, or why there is none, said to the agent. */
export async function findImage(named: string, cwd: string): Promise<Located> {
  try {
    const file = locate(named, cwd);
    const format = await formatOf(file);
    return format
      ? { file, format }
      : { problem: `${named} is not a PNG, JPEG, WebP, GIF or BMP image` };
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return {
      problem:
        code === "ENOENT" || code === "ENOTDIR"
          ? `no file at ${named}`
          : `${named} could not be read (${code ?? String(error)})`,
    };
  }
}
